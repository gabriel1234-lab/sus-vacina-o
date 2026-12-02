#!/usr/bin/env python3
"""Script de carga ETL do Caderneta Viva.

Responsabilidades:
1. Agregar registros anonimizados do OpenDataSUS por município, vacina e dose,
   descartando imediatamente quaisquer colunas identificáveis ou sensíveis.
2. Consultar a API de Localidades, Agregados (Censo 2022 - Tabela 9514) e Malhas
   do IBGE para a UF escolhida.
3. Gerar data/vacinacao_agregada.json, data/populacao_ibge.json e data/malha_uf.geojson.

Nunca versione os arquivos brutos da pasta raw/.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import contextlib
import csv
import gzip
import io
import json
import os
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
CONFIG_PATH = BASE_DIR / "config" / "metas.json"

UF_CODIGOS = {
    "RO": 11, "AC": 12, "AM": 13, "RR": 14, "PA": 15, "AP": 16, "TO": 17,
    "MA": 21, "PI": 22, "CE": 23, "RN": 24, "PB": 25, "PE": 26, "AL": 27,
    "SE": 28, "BA": 29, "MG": 31, "ES": 32, "RJ": 33, "SP": 35, "PR": 41,
    "SC": 42, "RS": 43, "MS": 50, "MT": 51, "GO": 52, "DF": 53,
}

# Colunas permitidas na leitura do arquivo bruto do OpenDataSUS.
# Todas as demais colunas (documentos, data de nascimento, CEP, raça, sexo, etc.)
# são descartadas durante a leitura e nunca são gravadas no arquivo agregado.
COLUNAS_MUNICIPIO_CANDIDATAS = [
    "estabelecimento_municipio_codigo",
    "paciente_endereco_coibgemunicipio",
    "co_municipio_estabelecimento",
    "codigo_municipio_estabelecimento",
    "co_municipio_paciente",
    "codigo_municipio_paciente",
    "co_municipio_ibge",
    "municipio_ibge",
    "cod_ibge",
]
COLUNAS_MUNICIPIO_NOME_CANDIDATAS = [
    "estabelecimento_municipio_nome",
    "paciente_endereco_nmmunicipio",
    "no_municipio_estabelecimento",
    "nome_municipio_estabelecimento",
    "no_municipio_paciente",
    "nome_municipio_paciente",
    "municipio_nome",
    "municipio",
]
COLUNAS_VACINA_CANDIDATAS = [
    "vacina_nome",
    "ds_vacina",
    "sg_imunobiologico",
    "sg_vacina",
    "imuno",
    "vacina",
    "ds_nome",
]
COLUNAS_DOSE_CANDIDATAS = [
    "vacina_descricao_dose",
    "ds_tipo_dose",
    "ds_dose_vacina",
    "ds_dose",
    "dose",
]
COLUNAS_DATA_CANDIDATAS = [
    "vacina_dataaplicacao",
    "dt_vacina",
    "data_vacina",
    "data_aplicacao",
    "ano",
]


def normalizar_texto(valor: str) -> str:
    """Remove acentos e normaliza espaços/maiúsculas para comparação."""
    texto = unicodedata.normalize("NFKD", (valor or "").strip())
    sem_acento = "".join(ch for ch in texto if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", sem_acento).upper()


def normalizar_codigo_ibge(codigo: str, mapa_6_para_7: dict[str, str] | None = None) -> str:
    """Normaliza código IBGE para 7 dígitos quando possível."""
    digitos = re.sub(r"\D", "", str(codigo or ""))
    if not digitos:
        return ""
    if len(digitos) == 7:
        return digitos
    if len(digitos) == 6 and mapa_6_para_7 and digitos in mapa_6_para_7:
        return mapa_6_para_7[digitos]
    return digitos


def detectar_coluna(cabecalho: list[str], candidatas: list[str]) -> str | None:
    """Encontra o nome real da coluna no cabeçalho ignorando maiúsculas/minúsculas."""
    mapa = {col.strip().lower(): col for col in cabecalho}
    for cand in candidatas:
        if cand in mapa:
            return mapa[cand]
    return None


@contextlib.contextmanager
def abrir_linhas_csv(caminho: Path) -> Iterable[io.TextIOBase]:
    """Abre arquivo CSV plano, .gz ou .zip contendo um CSV garantindo fechamento."""
    sufixo = caminho.suffix.lower()
    if sufixo == ".gz":
        with gzip.open(caminho, "rb") as bruto:
            amostra = bruto.read(4096)
            bruto.seek(0)
            encoding = "utf-8-sig" if _parece_utf8(amostra) else "latin-1"
            with io.TextIOWrapper(bruto, encoding=encoding, newline="") as txt:
                yield txt
        return
    if sufixo == ".zip":
        with zipfile.ZipFile(caminho, "r") as zf:
            nomes_csv = [n for n in zf.namelist() if n.lower().endswith(".csv")]
            if not nomes_csv:
                raise ValueError(f"Nenhum arquivo .csv encontrado dentro de {caminho}")
            with zf.open(nomes_csv[0], "r") as membro_amostra:
                amostra = membro_amostra.read(4096)
            encoding = "utf-8-sig" if _parece_utf8(amostra) else "latin-1"
            with zf.open(nomes_csv[0], "r") as membro, io.TextIOWrapper(
                membro, encoding=encoding, newline=""
            ) as txt:
                yield txt
        return

    with open(caminho, "rb") as f:
        amostra = f.read(4096)
    encoding = "utf-8-sig" if _parece_utf8(amostra) else "latin-1"
    with open(caminho, "r", encoding=encoding, newline="") as txt:
        yield txt


def _parece_utf8(amostra: bytes) -> bool:
    try:
        amostra.decode("utf-8-sig")
        return True
    except UnicodeDecodeError:
        return False


def _acumular_csv_em_contagem(
    caminho_csv: Path,
    contagem: dict[tuple[str, str, str, str], int],
    nomes_municipio: dict[str, str],
    uf: str | None = None,
    ano: int | None = None,
    mapa_6_para_7: dict[str, str] | None = None,
) -> tuple[int, int]:
    """Lê um CSV/.gz/.zip do OpenDataSUS e acumula contagens descartando colunas identificáveis."""
    linhas_lidas = 0
    linhas_consideradas = 0

    with abrir_linhas_csv(caminho_csv) as handle:
        primeira_linha = handle.readline()
        if not primeira_linha:
            raise ValueError("Arquivo CSV vazio.")
        delimitador = ";" if primeira_linha.count(";") >= primeira_linha.count(",") else ","
        handle.seek(0)

        leitor = csv.DictReader(handle, delimiter=delimitador)
        if not leitor.fieldnames:
            raise ValueError("Cabeçalho CSV não encontrado.")

        col_mun = detectar_coluna(leitor.fieldnames, COLUNAS_MUNICIPIO_CANDIDATAS)
        col_mun_nome = detectar_coluna(leitor.fieldnames, COLUNAS_MUNICIPIO_NOME_CANDIDATAS)
        col_vac = detectar_coluna(leitor.fieldnames, COLUNAS_VACINA_CANDIDATAS)
        col_dose = detectar_coluna(leitor.fieldnames, COLUNAS_DOSE_CANDIDATAS)
        col_data = detectar_coluna(leitor.fieldnames, COLUNAS_DATA_CANDIDATAS)

        if not col_mun or not col_vac or not col_dose:
            raise ValueError(
                "Colunas obrigatórias não encontradas no CSV. "
                f"Encontradas: {leitor.fieldnames}"
            )

        prefixo_uf = str(UF_CODIGOS[uf.upper()]) if uf and uf.upper() in UF_CODIGOS else None

        for linha in leitor:
            linhas_lidas += 1

            # Projeção estrita: lê apenas os campos agregáveis, descartando todo o resto.
            cod_bruto = linha.get(col_mun, "")
            cod_ibge = normalizar_codigo_ibge(cod_bruto, mapa_6_para_7)
            if not cod_ibge:
                continue

            if prefixo_uf and not cod_ibge.startswith(prefixo_uf):
                continue

            if ano is not None and col_data:
                valor_data = str(linha.get(col_data, "")).strip()
                if valor_data and not valor_data.startswith(str(ano)):
                    # Suporta também formato DD/MM/AAAA
                    match_ano = re.search(r"(19|20)\d{2}", valor_data)
                    if not match_ano or match_ano.group(0) != str(ano):
                        continue

            vacina = re.sub(r"\s+", " ", str(linha.get(col_vac, "")).strip())
            dose = re.sub(r"\s+", " ", str(linha.get(col_dose, "")).strip())
            if not vacina or not dose:
                continue

            if cod_ibge not in nomes_municipio and col_mun_nome:
                nome_bruto = re.sub(r"\s+", " ", str(linha.get(col_mun_nome, "")).strip())
                if nome_bruto:
                    nomes_municipio[cod_ibge] = nome_bruto

            nome_mun = nomes_municipio.get(cod_ibge, cod_ibge)
            contagem[(cod_ibge, nome_mun, vacina, dose)] += 1
            linhas_consideradas += 1

    return linhas_lidas, linhas_consideradas


def _montar_saida_agregada(
    contagem: dict[tuple[str, str, str, str], int],
    uf: str | None,
    ano: int | None,
    fonte: str,
    linhas_lidas: int,
    linhas_consideradas: int,
) -> dict[str, Any]:
    registros = [
        {
            "municipio_ibge": cod_ibge,
            "municipio_nome": nome_mun,
            "vacina": vacina,
            "dose": dose,
            "doses_aplicadas": total,
        }
        for (cod_ibge, nome_mun, vacina, dose), total in sorted(contagem.items())
    ]

    return {
        "uf": uf.upper() if uf else None,
        "ano": ano,
        "gerado_em": datetime.now(timezone.utc).isoformat(),
        "fonte": fonte,
        "linhas_processadas": linhas_lidas,
        "doses_agregadas": linhas_consideradas,
        "registros": registros,
    }


def agregar_opendatasus(
    caminho_csv: Path,
    uf: str | None = None,
    ano: int | None = None,
    mapa_6_para_7: dict[str, str] | None = None,
    mapa_nomes_ibge: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Agrega registros do OpenDataSUS por município, vacina e dose.

    Colunas identificáveis são descartadas no momento da leitura.
    """
    contagem: dict[tuple[str, str, str, str], int] = defaultdict(int)
    nomes_municipio: dict[str, str] = dict(mapa_nomes_ibge or {})
    linhas_lidas, linhas_consideradas = _acumular_csv_em_contagem(
        caminho_csv=caminho_csv,
        contagem=contagem,
        nomes_municipio=nomes_municipio,
        uf=uf,
        ano=ano,
        mapa_6_para_7=mapa_6_para_7,
    )
    return _montar_saida_agregada(
        contagem=contagem,
        uf=uf,
        ano=ano,
        fonte="OpenDataSUS — registros anonimizados agregados por município, vacina e dose",
        linhas_lidas=linhas_lidas,
        linhas_consideradas=linhas_consideradas,
    )


def buscar_opendatasus_s3_mensal(
    uf: str,
    ano: int,
    meses: list[str],
    mapa_6_para_7: dict[str, str] | None = None,
    mapa_nomes_ibge: dict[str, str] | None = None,
    manter_bruto: bool = False,
) -> dict[str, Any]:
    """Baixa os arquivos mensais .csv.zip do OpenDataSUS (S3), agrega localmente e remove o bruto temporário."""
    raw_dir = BASE_DIR / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    contagem: dict[tuple[str, str, str, str], int] = defaultdict(int)
    nomes_municipio: dict[str, str] = dict(mapa_nomes_ibge or {})
    total_lidas = 0
    total_consideradas = 0
    meses_processados: list[str] = []

    for mes in meses:
        mes_limpo = mes.strip().lower()
        if not mes_limpo:
            continue
        nome_arquivo = f"vacinacao_{mes_limpo}_{ano}_csv.zip"
        url = f"https://s3.sa-east-1.amazonaws.com/ckan.saude.gov.br/PNI/csv/{nome_arquivo}"
        destino = raw_dir / nome_arquivo
        print(f"[OpenDataSUS S3] Baixando {nome_arquivo}...")
        req = urllib.request.Request(url, headers={"User-Agent": "CadernetaViva-ETL/1.0"})
        with urllib.request.urlopen(req, timeout=300) as resp, open(destino, "wb") as out:
            while True:
                bloco = resp.read(1024 * 1024)
                if not bloco:
                    break
                out.write(bloco)

        print(f"[OpenDataSUS S3] Agregando {nome_arquivo} para {uf.upper()}...")
        try:
            lidas, consideradas = _acumular_csv_em_contagem(
                caminho_csv=destino,
                contagem=contagem,
                nomes_municipio=nomes_municipio,
                uf=uf,
                ano=ano,
                mapa_6_para_7=mapa_6_para_7,
            )
            total_lidas += lidas
            total_consideradas += consideradas
            meses_processados.append(mes_limpo)
        finally:
            if not manter_bruto and destino.exists():
                destino.unlink()

    return _montar_saida_agregada(
        contagem=contagem,
        uf=uf,
        ano=ano,
        fonte=f"OpenDataSUS S3 (CSV mensais {ano}: {', '.join(meses_processados)}) — agregado por município, vacina e dose",
        linhas_lidas=total_lidas,
        linhas_consideradas=total_consideradas,
    )


def _extrair_primeiro_campo(registro: dict[str, Any], chaves: list[str]) -> str:
    mapa = {k.lower(): v for k, v in registro.items()}
    for chave in chaves:
        val = mapa.get(chave.lower())
        if val is not None and str(val).strip() != "":
            return str(val).strip()
    return ""


def _carregar_valueset_fhir(nome_valueset: str) -> dict[str, str]:
    """Lê um ValueSet oficial da terminologia RNDS/MS (terminologia.saude.gov.br)."""
    url = f"https://terminologia.saude.gov.br/fhir/ValueSet-{nome_valueset}.json"
    dados = fetch_json(url, timeout=30)
    mapa: dict[str, str] = {}
    for bloco in dados.get("compose", {}).get("include", []):
        for item in bloco.get("concept", []):
            cod = str(item.get("code", "")).strip()
            disp = str(item.get("display", "")).strip()
            if cod and disp:
                mapa[cod] = disp
    return mapa


def buscar_terminologia_rnds() -> tuple[dict[str, str], dict[str, str]]:
    """Consulta as tabelas oficiais BRImunobiologico e BRDose da RNDS/MS."""
    try:
        mapa_vacinas = _carregar_valueset_fhir("BRImunobiologico")
        mapa_doses = _carregar_valueset_fhir("BRDose")
        return mapa_vacinas, mapa_doses
    except Exception:
        return {}, {}


def _acumular_api_em_contagem(
    registros_brutos: Iterable[dict[str, Any]],
    contagem: dict[tuple[str, str, str, str], int],
    nomes_municipio: dict[str, str],
    prefixo_uf: str,
    mapa_6_para_7: dict[str, str] | None = None,
    mapa_vacinas: dict[str, str] | None = None,
    mapa_doses: dict[str, str] | None = None,
) -> tuple[int, int]:
    chaves_mun = COLUNAS_MUNICIPIO_CANDIDATAS + [
        "co_municipio",
        "codigomunicipio",
        "codigo_municipio",
        "id_municipio",
        "co_municipio_aplicacao",
    ]
    chaves_mun_nome = COLUNAS_MUNICIPIO_NOME_CANDIDATAS + [
        "no_municipio",
        "nomemunicipio",
        "nome_municipio",
    ]
    chaves_vac = COLUNAS_VACINA_CANDIDATAS + [
        "imunobiologico",
        "no_imunobiologico",
        "ds_imunobiologico",
    ]
    chaves_dose = COLUNAS_DOSE_CANDIDATAS + [
        "tipodose",
        "tipo_dose",
        "no_dose",
    ]
    chaves_cod_vac = ["codigo_vacina", "co_vacina"]
    chaves_cod_dose = ["codigo_dose_vacina", "co_dose_vacina"]

    linhas_lidas = 0
    linhas_consideradas = 0
    for item in registros_brutos:
        linhas_lidas += 1
        cod_bruto = _extrair_primeiro_campo(item, chaves_mun)
        cod_ibge = normalizar_codigo_ibge(cod_bruto, mapa_6_para_7)
        if not cod_ibge or not cod_ibge.startswith(prefixo_uf):
            continue

        vacina = re.sub(r"\s+", " ", _extrair_primeiro_campo(item, chaves_vac))
        if not vacina and mapa_vacinas:
            cod_vac = _extrair_primeiro_campo(item, chaves_cod_vac)
            vacina = mapa_vacinas.get(cod_vac, "")

        dose = re.sub(r"\s+", " ", _extrair_primeiro_campo(item, chaves_dose))
        if not dose and mapa_doses:
            cod_dose = _extrair_primeiro_campo(item, chaves_cod_dose)
            dose = mapa_doses.get(cod_dose, "")

        if not vacina or not dose:
            continue

        if cod_ibge not in nomes_municipio:
            nome_bruto = re.sub(r"\s+", " ", _extrair_primeiro_campo(item, chaves_mun_nome))
            if nome_bruto:
                nomes_municipio[cod_ibge] = nome_bruto

        nome_mun = nomes_municipio.get(cod_ibge, cod_ibge)
        contagem[(cod_ibge, nome_mun, vacina, dose)] += 1
        linhas_consideradas += 1

    return linhas_lidas, linhas_consideradas


def agregar_registros_api_opendatasus(
    registros_brutos: Iterable[dict[str, Any]],
    uf: str,
    ano: int,
    mapa_6_para_7: dict[str, str] | None = None,
    mapa_nomes_ibge: dict[str, str] | None = None,
    mapa_vacinas: dict[str, str] | None = None,
    mapa_doses: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Agrega registros retornados pela API do OpenDataSUS descartando campos extras."""
    contagem: dict[tuple[str, str, str, str], int] = defaultdict(int)
    nomes_municipio: dict[str, str] = dict(mapa_nomes_ibge or {})
    linhas_lidas, linhas_consideradas = _acumular_api_em_contagem(
        registros_brutos=registros_brutos,
        contagem=contagem,
        nomes_municipio=nomes_municipio,
        prefixo_uf=str(UF_CODIGOS[uf.upper()]),
        mapa_6_para_7=mapa_6_para_7,
        mapa_vacinas=mapa_vacinas,
        mapa_doses=mapa_doses,
    )
    return _montar_saida_agregada(
        contagem=contagem,
        uf=uf,
        ano=ano,
        fonte=f"OpenDataSUS API (doses-aplicadas-pni-{ano}) — agregado por município, vacina e dose",
        linhas_lidas=linhas_lidas,
        linhas_consideradas=linhas_consideradas,
    )


def _extrair_lote_api(resposta: Any) -> list[dict[str, Any]]:
    if isinstance(resposta, list):
        return resposta
    if isinstance(resposta, dict):
        return (
            resposta.get("doses")
            or resposta.get("registros")
            or resposta.get("data")
            or resposta.get("items")
            or next((v for v in resposta.values() if isinstance(v, list)), [])
        )
    return []


def buscar_opendatasus_api(
    uf: str,
    ano: int,
    mapa_6_para_7: dict[str, str] | None = None,
    mapa_nomes_ibge: dict[str, str] | None = None,
    limite_por_pagina: int = 1000,
    max_paginas: int = 200,
) -> dict[str, Any]:
    """Consulta a API oficial do Ministério da Saúde (apidadosabertos.saude.gov.br)."""
    uf_sigla = uf.upper()
    cod_uf = str(UF_CODIGOS[uf_sigla])
    caminho_api = f"/vacinacao/doses-aplicadas-pni-{ano}"
    param_uf_nome: str | None = None
    param_uf_valor: str | None = None

    try:
        swagger = fetch_json("https://apidadosabertos.saude.gov.br/static/swagger.json", timeout=30)
        paths = swagger.get("paths", {})
        for p, spec in paths.items():
            if f"pni-{ano}" in p or f"doses-aplicadas-pni-{ano}" in p:
                caminho_api = p
                params = spec.get("get", {}).get("parameters", [])
                nomes_params = [pr.get("name", "") for pr in params]
                for cand in ("sigla_uf", "sg_uf", "uf", "sigla_uf_estabelecimento"):
                    if cand in nomes_params:
                        param_uf_nome = cand
                        param_uf_valor = uf_sigla
                        break
                else:
                    for cand in ("codigo_uf", "co_uf"):
                        if cand in nomes_params:
                            param_uf_nome = cand
                            param_uf_valor = cod_uf
                            break
                break
    except Exception:
        pass

    print("[RNDS] Consultando terminologia oficial (BRImunobiologico / BRDose)...")
    mapa_vacinas, mapa_doses = buscar_terminologia_rnds()

    contagem: dict[tuple[str, str, str, str], int] = defaultdict(int)
    nomes_municipio: dict[str, str] = dict(mapa_nomes_ibge or {})
    prefixo_uf = str(UF_CODIGOS[uf_sigla])
    total_lidas = 0
    total_consideradas = 0

    def _buscar_pagina(pagina: int) -> list[dict[str, Any]]:
        params_qs: dict[str, Any] = {
            "limit": limite_por_pagina,
            "offset": pagina * limite_por_pagina,
        }
        if param_uf_nome and param_uf_valor:
            params_qs[param_uf_nome] = param_uf_valor
        url = f"https://apidadosabertos.saude.gov.br{caminho_api}?{urllib.parse.urlencode(params_qs)}"
        return _extrair_lote_api(fetch_json(url, timeout=60))

    paginas = list(range(max_paginas))
    for i in range(0, len(paginas), 2):
        lote_pags = paginas[i : i + 2]
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(lote_pags)) as pool:
            resultados = list(pool.map(_buscar_pagina, lote_pags))

        encerrar = False
        for lote in resultados:
            if not lote:
                encerrar = True
                break
            lidas, consideradas = _acumular_api_em_contagem(
                registros_brutos=lote,
                contagem=contagem,
                nomes_municipio=nomes_municipio,
                prefixo_uf=prefixo_uf,
                mapa_6_para_7=mapa_6_para_7,
                mapa_vacinas=mapa_vacinas,
                mapa_doses=mapa_doses,
            )
            total_lidas += lidas
            total_consideradas += consideradas
            if len(lote) < limite_por_pagina:
                encerrar = True
                break
        if (i + len(lote_pags)) % 20 == 0 or encerrar:
            print(
                f"[OpenDataSUS API] {i + len(lote_pags)}/{max_paginas} páginas "
                f"({total_lidas} lidas, {total_consideradas} de {uf_sigla})..."
            )
        if encerrar:
            break

    nota_escopo = (
        f" (amostra das primeiras {total_lidas} linhas nacionais — endpoint {ano} sem filtro por UF)"
        if not param_uf_nome
        else ""
    )
    return _montar_saida_agregada(
        contagem=contagem,
        uf=uf_sigla,
        ano=ano,
        fonte=f"OpenDataSUS API (doses-aplicadas-pni-{ano}){nota_escopo} — agregado por município, vacina e dose",
        linhas_lidas=total_lidas,
        linhas_consideradas=total_consideradas,
    )


def fetch_json(url: str, timeout: int = 60, tentativas: int = 4) -> Any:
    """Executa GET HTTP retornando JSON decodificado com retentativas para falhas transitórias."""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "CadernetaViva-ETL/1.0",
            "Accept": "application/json",
            "Connection": "close",
        },
    )
    ultimo_erro: Exception | None = None
    for tentativa in range(1, tentativas + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            ultimo_erro = err
            if err.code not in {429, 500, 502, 503, 504} or tentativa == tentativas:
                raise
        except (urllib.error.URLError, ConnectionResetError, TimeoutError, OSError) as err:
            ultimo_erro = err
            if tentativa == tentativas:
                raise
        time.sleep(1.5 * tentativa)
    raise ultimo_erro  # pragma: no cover


def buscar_municipios_uf(uf: str) -> tuple[list[dict[str, str]], dict[str, str], dict[str, str]]:
    """Busca lista de municípios da UF na API de Localidades do IBGE."""
    uf_sigla = uf.upper()
    url = f"https://servicodados.ibge.gov.br/api/v1/localidades/estados/{uf_sigla}/municipios"
    dados = fetch_json(url)
    municipios: list[dict[str, str]] = []
    mapa_6_para_7: dict[str, str] = {}
    mapa_nomes: dict[str, str] = {}

    for item in dados:
        cod7 = str(item["id"])
        nome = str(item["nome"])
        municipios.append({"codigo_ibge": cod7, "nome": nome})
        mapa_6_para_7[cod7[:6]] = cod7
        mapa_nomes[cod7] = nome

    return municipios, mapa_6_para_7, mapa_nomes


def _encontrar_classificacao_idade(metadados: dict[str, Any]) -> tuple[int, dict[str, str]]:
    """Localiza a classificação de idade e as categorias relevantes na Tabela 9514."""
    classificacoes = metadados.get("classificacoes", [])
    for clf in classificacoes:
        nome_clf = normalizar_texto(clf.get("nome", ""))
        if "IDADE" in nome_clf:
            categorias = clf.get("categorias", [])
            mapa_cat: dict[str, str] = {}
            for cat in categorias:
                nome_cat = normalizar_texto(cat.get("nome", ""))
                cat_id = str(cat["id"])
                if nome_cat == "TOTAL":
                    mapa_cat["total"] = cat_id
                elif "0 A 4 ANOS" in nome_cat:
                    mapa_cat["0_a_4_anos"] = cat_id
                elif nome_cat in {"MENOS DE 1 ANO", "0 ANO", "0 ANOS"}:
                    mapa_cat["menor_1_ano"] = cat_id
                elif nome_cat in {"1 ANO"}:
                    mapa_cat["1_ano"] = cat_id
            if mapa_cat:
                return int(clf["id"]), mapa_cat
    raise ValueError("Classificação de idade não encontrada nos metadados do agregado IBGE.")


def _chunks(itens: list[str], tamanho: int) -> Iterable[list[str]]:
    for i in range(0, len(itens), tamanho):
        yield itens[i : i + tamanho]


def buscar_populacao_ibge(uf: str, municipios: list[dict[str, str]]) -> dict[str, Any]:
    """Consulta a API Agregados v3 (Tabela 9514 - Censo 2022) para os municípios da UF."""
    metadados = fetch_json("https://servicodados.ibge.gov.br/api/v3/agregados/9514/metadados")
    periodos = metadados.get("periodicidade", {})
    clf_idade_id, mapa_categorias = _encontrar_classificacao_idade(metadados)

    # Descobre classificação de sexo para selecionar "Total" quando existir
    filtro_sexo = ""
    for clf in metadados.get("classificacoes", []):
        if "SEXO" in normalizar_texto(clf.get("nome", "")):
            for cat in clf.get("categorias", []):
                if normalizar_texto(cat.get("nome", "")) == "TOTAL":
                    filtro_sexo = f"|{clf['id']}[{cat['id']}]"
                    break

    ids_cat = ",".join(mapa_categorias.values())
    inverso_cat = {v: k for k, v in mapa_categorias.items()}
    por_municipio: dict[str, dict[str, Any]] = {
        m["codigo_ibge"]: {
            "codigo_ibge": m["codigo_ibge"],
            "nome": m["nome"],
            "faixas": {},
        }
        for m in municipios
    }

    codigos = [m["codigo_ibge"] for m in municipios]
    for lote in _chunks(codigos, 40):
        loc_param = urllib.parse.quote(f"N6[{','.join(lote)}]", safe="[],")
        clf_param = urllib.parse.quote(f"{clf_idade_id}[{ids_cat}]{filtro_sexo}", safe="[],|")
        url = (
            "https://servicodados.ibge.gov.br/api/v3/agregados/9514/"
            f"periodos/2022/variaveis/93?localidades={loc_param}&classificacao={clf_param}"
        )
        resposta = fetch_json(url, timeout=90)
        for variavel in resposta:
            for resultado in variavel.get("resultados", []):
                chave_faixa = None
                for cl in resultado.get("classificacoes", []):
                    if int(cl.get("id", -1)) == clf_idade_id:
                        cat_ids = list(cl.get("categoria", {}).keys())
                        if cat_ids and cat_ids[0] in inverso_cat:
                            chave_faixa = inverso_cat[cat_ids[0]]
                if not chave_faixa:
                    continue
                for serie in resultado.get("series", []):
                    cod_mun = str(serie["localidade"]["id"])
                    val_str = serie.get("serie", {}).get("2022", "0")
                    try:
                        valor = int(float(val_str))
                    except (TypeError, ValueError):
                        valor = 0
                    if cod_mun in por_municipio:
                        por_municipio[cod_mun]["faixas"][chave_faixa] = valor

    # Estima menor_1_ano e 1_ano a partir de 0_a_4_anos caso a tabela retorne apenas grupos quinquenais
    for mun in por_municipio.values():
        faixas = mun["faixas"]
        if "0_a_4_anos" in faixas:
            estimativa_coorte = round(faixas["0_a_4_anos"] / 5)
            faixas.setdefault("menor_1_ano", estimativa_coorte)
            faixas.setdefault("1_ano", estimativa_coorte)

    return {
        "uf": uf.upper(),
        "agregado": "9514",
        "periodo": "2022",
        "gerado_em": datetime.now(timezone.utc).isoformat(),
        "fonte": "IBGE — API Agregados v3 (Tabela 9514, Censo Demográfico 2022)",
        "observacao": (
            "Quando o recorte anual simples não está disponível diretamente, a população "
            "menor de 1 ano e de 1 ano é estimada pela fração 1/5 do grupo 0 a 4 anos."
        ),
        "municipios": list(por_municipio.values()),
    }


def buscar_malha_uf(uf: str, mapa_nomes: dict[str, str]) -> dict[str, Any]:
    """Baixa a malha GeoJSON de municípios da UF pela API de Malhas do IBGE."""
    uf_sigla = uf.upper()
    url = (
        f"https://servicodados.ibge.gov.br/api/v3/malhas/estados/{uf_sigla}"
        "?formato=application/vnd.geo+json&intrarregiao=municipio&qualidade=intermediaria"
    )
    geojson = fetch_json(url, timeout=90)
    for feat in geojson.get("features", []):
        props = feat.setdefault("properties", {})
        cod = str(props.get("codarea", ""))
        props["codigo_ibge"] = cod
        props["nome"] = mapa_nomes.get(cod, cod)
    return geojson


def salvar_json(caminho: Path, conteudo: Any) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    with open(caminho, "w", encoding="utf-8") as f:
        json.dump(conteudo, f, ensure_ascii=False, indent=2)


def atualizar_config_metas(uf: str, ano: int | None) -> None:
    if not CONFIG_PATH.exists():
        return
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    cfg["uf"] = uf.upper()
    if ano is not None:
        cfg["ano"] = ano
    salvar_json(CONFIG_PATH, cfg)


def carregar_env(caminho_env: Path = BASE_DIR / ".env") -> dict[str, str]:
    """Lê variáveis de ambiente e .env local sem sobrescrever variáveis já definidas."""
    env = dict(os.environ)
    if not caminho_env.exists():
        return env
    for linha in caminho_env.read_text(encoding="utf-8").splitlines():
        limpa = linha.strip()
        if not limpa or limpa.startswith("#") or "=" not in limpa:
            continue
        chave, valor = limpa.split("=", 1)
        env.setdefault(chave.strip(), valor.strip().strip('"').strip("'"))
    return env


def supabase_upsert(
    supabase_url: str,
    service_key: str,
    tabela: str,
    linhas: list[dict[str, Any]],
    on_conflict: str | None = None,
    tamanho_lote: int = 200,
) -> None:
    """Envia lotes de registros para a API REST (PostgREST) do Supabase."""
    if not linhas:
        return
    base = supabase_url.rstrip("/")
    query = f"?on_conflict={urllib.parse.quote(on_conflict)}" if on_conflict else ""
    url = f"{base}/rest/v1/{tabela}{query}"

    for i in range(0, len(linhas), tamanho_lote):
        lote = linhas[i : i + tamanho_lote]
        corpo = json.dumps(lote, ensure_ascii=False).encode("utf-8")
        headers = {
            "apikey": service_key,
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates,return=minimal",
            "User-Agent": "CadernetaViva-ETL/1.0",
        }
        # Chaves modernas (sb_secret_... / sb_publishable_...) não são JWT;
        # apenas chaves legacy (eyJ...) devem ir em Authorization: Bearer.
        if service_key.startswith("eyJ"):
            headers["Authorization"] = f"Bearer {service_key}"
        req = urllib.request.Request(
            url,
            data=corpo,
            method="POST",
            headers=headers,
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                resp.read()
        except urllib.error.HTTPError as err:
            detalhe = err.read().decode("utf-8", errors="ignore")
            raise RuntimeError(f"Erro Supabase POST {tabela} ({err.code}): {detalhe}") from err


def enviar_para_supabase(
    uf: str,
    populacao: dict[str, Any] | None = None,
    malha: dict[str, Any] | None = None,
    agregado: dict[str, Any] | None = None,
    calendario: list[dict[str, Any]] | None = None,
) -> None:
    """Publica os dados agregados e de referência no Supabase."""
    env = carregar_env()
    url = (env.get("VITE_SUPABASE_URL") or env.get("SUPABASE_URL") or "").strip()
    key = (
        env.get("SUPABASE_SERVICE_ROLE_KEY")
        or env.get("VITE_SUPABASE_ANON_KEY")
        or env.get("SUPABASE_ANON_KEY")
        or ""
    ).strip()
    if not url or not key:
        raise SystemExit(
            "Defina VITE_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no arquivo .env para enviar ao Supabase."
        )

    if populacao and populacao.get("municipios"):
        linhas_mun = [
            {
                "codigo_ibge": str(m["codigo_ibge"]),
                "uf": uf.upper(),
                "nome": m["nome"],
                "pop_total": int(m.get("faixas", {}).get("total", 0)),
                "pop_0_a_4_anos": int(m.get("faixas", {}).get("0_a_4_anos", 0)),
                "pop_menor_1_ano": int(m.get("faixas", {}).get("menor_1_ano", 0)),
                "pop_1_ano": int(m.get("faixas", {}).get("1_ano", 0)),
            }
            for m in populacao["municipios"]
        ]
        print(f"[Supabase] Enviando {len(linhas_mun)} municípios para municipios_ibge...")
        supabase_upsert(url, key, "municipios_ibge", linhas_mun, on_conflict="codigo_ibge")

    if malha and malha.get("features"):
        print(f"[Supabase] Enviando malha GeoJSON de {uf.upper()} para malhas_uf...")
        supabase_upsert(
            url,
            key,
            "malhas_uf",
            [{"uf": uf.upper(), "geojson": malha}],
            on_conflict="uf",
            tamanho_lote=1,
        )

    if agregado and agregado.get("registros"):
        ano_ref = int(agregado.get("ano") or 0)
        linhas_vac = [
            {
                "uf": uf.upper(),
                "ano": ano_ref,
                "municipio_ibge": str(r["municipio_ibge"]),
                "municipio_nome": r["municipio_nome"],
                "vacina": r["vacina"],
                "dose": r["dose"],
                "doses_aplicadas": int(r["doses_aplicadas"]),
            }
            for r in agregado["registros"]
        ]
        print(f"[Supabase] Enviando {len(linhas_vac)} registros agregados para vacinacao_agregada...")
        supabase_upsert(
            url,
            key,
            "vacinacao_agregada",
            linhas_vac,
            on_conflict="uf,ano,municipio_ibge,vacina,dose",
        )

    if calendario:
        linhas_cal = [
            {
                "vacina": item["vacina"],
                "idade_meses_inicio": int(item["idade_meses_inicio"]),
                "doses": item["doses"],
                "observacao": item.get("observação") or item.get("observacao") or "",
            }
            for item in calendario
        ]
        print(f"[Supabase] Atualizando {len(linhas_cal)} itens em calendario_vacinal...")
        req_del = urllib.request.Request(
            f"{url.rstrip('/')}/rest/v1/calendario_vacinal?id=gt.0",
            method="DELETE",
            headers={
                "apikey": key,
                "User-Agent": "CadernetaViva-ETL/1.0",
                **({"Authorization": f"Bearer {key}"} if key.startswith("eyJ") else {}),
            },
        )
        try:
            with urllib.request.urlopen(req_del, timeout=30) as resp:
                resp.read()
        except urllib.error.HTTPError as err:
            detalhe = err.read().decode("utf-8", errors="ignore")
            raise RuntimeError(f"Erro Supabase DELETE calendario_vacinal ({err.code}): {detalhe}") from err
        supabase_upsert(url, key, "calendario_vacinal", linhas_cal)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Carga ETL Caderneta Viva (OpenDataSUS + IBGE Agregados + Malha GeoJSON)."
    )
    parser.add_argument("--uf", required=True, help="Sigla da UF escolhida (ex.: SP, MG, BA).")
    parser.add_argument("--ano", type=int, default=None, help="Ano de referência (ex.: 2024).")
    parser.add_argument(
        "--csv",
        type=Path,
        default=None,
        help="Caminho para o arquivo bruto do OpenDataSUS (.csv, .csv.gz ou .zip) na pasta raw/.",
    )
    parser.add_argument(
        "--fonte-api",
        action="store_true",
        help="Consulta diretamente a API do OpenDataSUS (apidadosabertos.saude.gov.br) para UF e ano.",
    )
    parser.add_argument(
        "--meses",
        type=str,
        default=None,
        help="Meses separados por vírgula para baixar do S3 do OpenDataSUS (ex.: nov ou jan,fev,mar).",
    )
    parser.add_argument(
        "--manter-bruto",
        action="store_true",
        help="Mantém os .zip mensais baixados em raw/ em vez de apagar após agregar.",
    )
    parser.add_argument(
        "--max-paginas",
        type=int,
        default=200,
        help="Limite máximo de páginas consultadas na API do OpenDataSUS (padrão: 200).",
    )
    parser.add_argument(
        "--pular-ibge",
        action="store_true",
        help="Não consulta APIs do IBGE (útil ao reprocessar apenas o CSV com data/populacao_ibge.json existente).",
    )
    parser.add_argument(
        "--supabase",
        action="store_true",
        help="Envia os dados gerados para as tabelas do Supabase configuradas no .env.",
    )
    parser.add_argument(
        "--enviar-calendario",
        action="store_true",
        help="Inclui data/calendario.json no envio para o Supabase (quando não vazio).",
    )
    parser.add_argument(
        "--apenas-calendario",
        action="store_true",
        help="Envia apenas data/calendario.json ao Supabase sem consultar IBGE ou OpenDataSUS.",
    )
    args = parser.parse_args()

    uf = args.uf.upper()
    if uf not in UF_CODIGOS:
        raise SystemExit(f"UF inválida: {uf}")

    if args.apenas_calendario:
        cal_dados = None
        if (DATA_DIR / "calendario.json").exists():
            with open(DATA_DIR / "calendario.json", "r", encoding="utf-8") as f:
                cal_lido = json.load(f)
            if isinstance(cal_lido, list) and cal_lido:
                cal_dados = cal_lido
        if not cal_dados:
            raise SystemExit("data/calendario.json está vazio.")
        enviar_para_supabase(uf=uf, calendario=cal_dados)
        print("[Concluído] Calendário enviado ao Supabase.")
        return

    mapa_6_para_7: dict[str, str] = {}
    mapa_nomes: dict[str, str] = {}
    pop_dados: dict[str, Any] | None = None
    malha_dados: dict[str, Any] | None = None
    agregado_dados: dict[str, Any] | None = None

    if not args.pular_ibge:
        print(f"[IBGE] Buscando municípios de {uf}...")
        municipios, mapa_6_para_7, mapa_nomes = buscar_municipios_uf(uf)

        print(f"[IBGE] Consultando Agregados v3 (Tabela 9514) para {len(municipios)} municípios...")
        pop_dados = buscar_populacao_ibge(uf, municipios)
        salvar_json(DATA_DIR / "populacao_ibge.json", pop_dados)
        print(f"[IBGE] Salvo: {DATA_DIR / 'populacao_ibge.json'}")

        print(f"[IBGE] Baixando malha GeoJSON de {uf}...")
        malha_dados = buscar_malha_uf(uf, mapa_nomes)
        salvar_json(DATA_DIR / "malha_uf.geojson", malha_dados)
        print(f"[IBGE] Salvo: {DATA_DIR / 'malha_uf.geojson'}")
    else:
        if (DATA_DIR / "populacao_ibge.json").exists():
            with open(DATA_DIR / "populacao_ibge.json", "r", encoding="utf-8") as f:
                pop_dados = json.load(f)
            for m in pop_dados.get("municipios", []):
                cod = str(m["codigo_ibge"])
                mapa_6_para_7[cod[:6]] = cod
                mapa_nomes[cod] = m["nome"]
        if (DATA_DIR / "malha_uf.geojson").exists():
            with open(DATA_DIR / "malha_uf.geojson", "r", encoding="utf-8") as f:
                malha_dados = json.load(f)

    if args.meses:
        if args.ano is None:
            raise SystemExit("Informe --ano ao usar --meses (ex.: --ano 2026 --meses fev).")
        lista_meses = [m.strip().lower() for m in args.meses.split(",") if m.strip()]
        agregado_dados = buscar_opendatasus_s3_mensal(
            uf=uf,
            ano=args.ano,
            meses=lista_meses,
            mapa_6_para_7=mapa_6_para_7,
            mapa_nomes_ibge=mapa_nomes,
            manter_bruto=args.manter_bruto,
        )
        salvar_json(DATA_DIR / "vacinacao_agregada.json", agregado_dados)
        print(
            f"[OpenDataSUS S3] Salvo: {DATA_DIR / 'vacinacao_agregada.json'} "
            f"({len(agregado_dados['registros'])} linhas agregadas, {agregado_dados['doses_agregadas']} doses)."
        )
    elif args.fonte_api:
        if args.ano is None:
            raise SystemExit("Informe --ano ao usar --fonte-api (ex.: --ano 2024).")
        print(f"[OpenDataSUS API] Consultando doses aplicadas de {uf}/{args.ano}...")
        agregado_dados = buscar_opendatasus_api(
            uf=uf,
            ano=args.ano,
            mapa_6_para_7=mapa_6_para_7,
            mapa_nomes_ibge=mapa_nomes,
            max_paginas=args.max_paginas,
        )
        salvar_json(DATA_DIR / "vacinacao_agregada.json", agregado_dados)
        print(
            f"[OpenDataSUS API] Salvo: {DATA_DIR / 'vacinacao_agregada.json'} "
            f"({len(agregado_dados['registros'])} linhas agregadas, {agregado_dados['doses_agregadas']} doses)."
        )
    elif args.csv:
        if not args.csv.exists():
            raise SystemExit(f"Arquivo CSV não encontrado: {args.csv}")
        print(f"[OpenDataSUS] Agregando {args.csv} (descartando colunas identificáveis)...")
        agregado_dados = agregar_opendatasus(
            args.csv,
            uf=uf,
            ano=args.ano,
            mapa_6_para_7=mapa_6_para_7,
            mapa_nomes_ibge=mapa_nomes,
        )
        salvar_json(DATA_DIR / "vacinacao_agregada.json", agregado_dados)
        print(
            f"[OpenDataSUS] Salvo: {DATA_DIR / 'vacinacao_agregada.json'} "
            f"({len(agregado_dados['registros'])} linhas agregadas, {agregado_dados['doses_agregadas']} doses)."
        )
    elif (DATA_DIR / "vacinacao_agregada.json").exists():
        with open(DATA_DIR / "vacinacao_agregada.json", "r", encoding="utf-8") as f:
            vac_existente = json.load(f)
        if vac_existente.get("registros"):
            agregado_dados = vac_existente

    if args.supabase:
        cal_dados = None
        if args.enviar_calendario and (DATA_DIR / "calendario.json").exists():
            with open(DATA_DIR / "calendario.json", "r", encoding="utf-8") as f:
                cal_lido = json.load(f)
            if isinstance(cal_lido, list) and cal_lido:
                cal_dados = cal_lido
        enviar_para_supabase(
            uf=uf,
            populacao=pop_dados,
            malha=malha_dados,
            agregado=agregado_dados,
            calendario=cal_dados,
        )

    atualizar_config_metas(uf, args.ano)
    print("[Concluído] Carga atualizada com sucesso.")


if __name__ == "__main__":
    main()
