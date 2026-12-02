import json
import tempfile
import unittest
from pathlib import Path

from scripts.carga_dados import agregar_opendatasus, agregar_registros_api_opendatasus


class TestCargaDados(unittest.TestCase):
    def test_agrega_api_opendatasus_e_descarta_extras(self) -> None:
        brutos = [
            {
                "co_municipio_estabelecimento": "330455",
                "no_municipio_estabelecimento": "Rio de Janeiro",
                "ds_vacina": "BCG",
                "ds_dose": "Dose Única",
                "cpf_paciente": "00000000000",
            },
            {
                "co_municipio_estabelecimento": "330455",
                "no_municipio_estabelecimento": "Rio de Janeiro",
                "ds_vacina": "BCG",
                "ds_dose": "Dose Única",
                "cpf_paciente": "11111111111",
            },
        ]
        resultado = agregar_registros_api_opendatasus(
            brutos,
            uf="RJ",
            ano=2024,
            mapa_6_para_7={"330455": "3304557"},
            mapa_nomes_ibge={"3304557": "Rio de Janeiro"},
        )
        self.assertEqual(resultado["uf"], "RJ")
        self.assertEqual(resultado["doses_agregadas"], 2)
        self.assertEqual(resultado["registros"][0]["municipio_ibge"], "3304557")
        self.assertNotIn("00000000000", json.dumps(resultado))

    def test_agrega_api_2026_com_terminologia_rnds(self) -> None:
        brutos = [
            {
                "codigo_municipio_estabelecimento": "330100",
                "nome_municipio_estabelecimento": "CAMPOS DOS GOYTACAZES",
                "codigo_vacina": "42",
                "codigo_dose_vacina": "3",
                "codigo_paciente": "hash_privado_1",
            },
            {
                "codigo_municipio_estabelecimento": "314330",
                "nome_municipio_estabelecimento": "MONTES CLAROS",
                "codigo_vacina": "22",
                "codigo_dose_vacina": "1",
                "codigo_paciente": "hash_privado_2",
            },
        ]
        resultado = agregar_registros_api_opendatasus(
            brutos,
            uf="RJ",
            ano=2026,
            mapa_6_para_7={"330100": "3301008"},
            mapa_nomes_ibge={"3301008": "Campos dos Goytacazes"},
            mapa_vacinas={"42": "PENTA", "22": "VIP"},
            mapa_doses={"1": "1ª Dose", "3": "3ª Dose"},
        )
        self.assertEqual(resultado["doses_agregadas"], 1)
        self.assertEqual(resultado["registros"][0]["vacina"], "PENTA")
        self.assertEqual(resultado["registros"][0]["dose"], "3ª Dose")
        self.assertNotIn("hash_privado", json.dumps(resultado))

    def test_agrega_e_descarta_colunas_identificaveis(self) -> None:
        conteudo_csv = (
            "paciente_id;paciente_dataNascimento;paciente_endereco_cep;"
            "estabelecimento_municipio_codigo;estabelecimento_municipio_nome;"
            "vacina_nome;vacina_descricao_dose;vacina_dataAplicacao\n"
            "abc123;1999-01-01;01001000;355030;Sao Paulo;BCG;Dose Unica;2024-03-10\n"
            "def456;2024-02-01;01002000;355030;Sao Paulo;BCG;Dose Unica;2024-04-11\n"
            "ghi789;2023-05-01;20010000;330455;Rio de Janeiro;BCG;Dose Unica;2024-04-11\n"
            "jkl000;2022-05-01;01003000;355030;Sao Paulo;Pentavalente;3a Dose;2023-08-01\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            caminho = Path(tmp) / "teste.csv"
            caminho.write_text(conteudo_csv, encoding="utf-8")

            resultado = agregar_opendatasus(
                caminho,
                uf="SP",
                ano=2024,
                mapa_6_para_7={"355030": "3550308"},
                mapa_nomes_ibge={"3550308": "São Paulo"},
            )

        self.assertEqual(resultado["uf"], "SP")
        self.assertEqual(resultado["ano"], 2024)
        self.assertEqual(resultado["doses_agregadas"], 2)
        self.assertEqual(len(resultado["registros"]), 1)

        registro = resultado["registros"][0]
        self.assertEqual(registro["municipio_ibge"], "3550308")
        self.assertEqual(registro["municipio_nome"], "São Paulo")
        self.assertEqual(registro["vacina"], "BCG")
        self.assertEqual(registro["dose"], "Dose Unica")
        self.assertEqual(registro["doses_aplicadas"], 2)

        serializado = json.dumps(resultado)
        self.assertNotIn("abc123", serializado)
        self.assertNotIn("1999-01-01", serializado)
        self.assertNotIn("01001000", serializado)
        self.assertNotIn("paciente_id", serializado)

    def test_agrega_formato_csv_2026(self) -> None:
        conteudo_csv = (
            "co_documento;co_paciente;co_municipio_estabelecimento;"
            "no_municipio_estabelecimento;sg_imunobiologico;dt_vacina;ds_tipo_dose\n"
            "doc1;pac1;330100;CAMPOS DOS GOYTACAZES;Penta;2026-02-09;3ª Dose\n"
            "doc2;pac2;330100;CAMPOS DOS GOYTACAZES;Penta;2026-02-10;3ª Dose\n"
            "doc3;pac3;314330;MONTES CLAROS;Penta;2026-02-10;3ª Dose\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            caminho = Path(tmp) / "vacinacao_2026.csv"
            caminho.write_text(conteudo_csv, encoding="utf-8")

            resultado = agregar_opendatasus(
                caminho,
                uf="RJ",
                ano=2026,
                mapa_6_para_7={"330100": "3301008"},
                mapa_nomes_ibge={"3301008": "Campos dos Goytacazes"},
            )

        self.assertEqual(resultado["doses_agregadas"], 2)
        self.assertEqual(resultado["registros"][0]["municipio_ibge"], "3301008")
        self.assertEqual(resultado["registros"][0]["vacina"], "Penta")
        self.assertEqual(resultado["registros"][0]["dose"], "3ª Dose")
        self.assertNotIn("pac1", json.dumps(resultado))


if __name__ == "__main__":
    unittest.main()
