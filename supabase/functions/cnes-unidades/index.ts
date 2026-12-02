// Supabase Edge Function: proxy CORS + normalização da API oficial CNES (DataSUS / Ministério da Saúde)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@^1";

interface ReqPayload {
  codigo_uf?: string | number;
  codigo_municipio?: string | number;
  nome_municipio?: string;
  max_paginas?: number;
}

interface CnesEstabelecimento {
  codigo_cnes?: string | number;
  codigo_municipio?: string | number;
  codigo_tipo_unidade?: number;
  nome_fantasia?: string;
  nome_razao_social?: string;
  endereco_estabelecimento?: string;
  numero_estabelecimento?: string;
  bairro_estabelecimento?: string;
  codigo_cep_estabelecimento?: string;
  numero_telefone_estabelecimento?: string;
  descricao_turno_atendimento?: string;
  estabelecimento_faz_atendimento_ambulatorial_sus?: string;
  latitude_estabelecimento_decimo_grau?: number | null;
  longitude_estabelecimento_decimo_grau?: number | null;
}

const CNES_API_URL = "https://apidadosabertos.saude.gov.br/cnes/estabelecimentos";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function formatarCep(cep?: string): string {
  const digitos = (cep || "").replace(/\D/g, "");
  if (digitos.length === 8) {
    return `${digitos.slice(0, 5)}-${digitos.slice(5)}`;
  }
  return digitos;
}

function formatarEndereco(item: CnesEstabelecimento): string {
  const rua = (item.endereco_estabelecimento || "").trim();
  const numero = (item.numero_estabelecimento || "").trim();
  const bairro = (item.bairro_estabelecimento || "").trim();
  const cep = formatarCep(item.codigo_cep_estabelecimento);

  const logradouro = [rua, numero].filter(Boolean).join(", ");
  const partes = [logradouro, bairro, cep ? `CEP ${cep}` : ""].filter(Boolean);
  return partes.join(" — ");
}

async function buscarPaginaCnes(params: {
  codigoUf: string;
  codigoMunicipio6: string;
  tipoUnidade: number;
  offset: number;
  limit: number;
}): Promise<CnesEstabelecimento[]> {
  const query = new URLSearchParams({
    codigo_uf: params.codigoUf,
    codigo_tipo_unidade: String(params.tipoUnidade),
    status: "1",
    limit: String(params.limit),
    offset: String(params.offset),
  });
  if (params.codigoMunicipio6) {
    query.set("codigo_municipio", params.codigoMunicipio6);
  }

  const resp = await fetch(`${CNES_API_URL}?${query.toString()}`, {
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error(`API CNES retornou status ${resp.status}`);
  }
  const json = await resp.json();
  return Array.isArray(json?.estabelecimentos) ? json.estabelecimentos : [];
}

async function buscarPorTipo(
  codigoUf: string,
  codigoMunicipio6: string,
  tipoUnidade: number,
  maxPaginas: number
): Promise<CnesEstabelecimento[]> {
  const limit = 20;
  const primeira = await buscarPaginaCnes({
    codigoUf,
    codigoMunicipio6,
    tipoUnidade,
    offset: 0,
    limit,
  });

  if (primeira.length < limit || maxPaginas <= 1) {
    return primeira;
  }

  const offsets = Array.from({ length: maxPaginas - 1 }, (_, i) => (i + 1) * limit);
  const restantes = await Promise.all(
    offsets.map((offset) =>
      buscarPaginaCnes({ codigoUf, codigoMunicipio6, tipoUnidade, offset, limit }).catch(() => [])
    )
  );

  return [primeira, ...restantes].flat();
}

const supabaseFetch = withSupabase(
  { auth: ["publishable", "secret"] },
  async (req: Request) => {
    try {
      const url = new URL(req.url);
      let body: ReqPayload = {};
      if (req.method !== "GET" && req.method !== "HEAD") {
        body = await req.json().catch(() => ({}));
      }

      const rawUf = String(body.codigo_uf ?? url.searchParams.get("codigo_uf") ?? "33");
      const codigoUf = rawUf.replace(/\D/g, "") || "33";

      const rawMun = String(
        body.codigo_municipio ?? url.searchParams.get("codigo_municipio") ?? ""
      ).replace(/\D/g, "");
      const codigoIbge = rawMun.length === 7 ? rawMun : "";
      const codigoMunicipio6 = rawMun.length >= 6 ? rawMun.slice(0, 6) : "";

      const nomeMunicipio = String(
        body.nome_municipio ?? url.searchParams.get("nome_municipio") ?? ""
      ).trim();

      const maxPaginasParam = Number(
        body.max_paginas ?? url.searchParams.get("max_paginas") ?? 6
      );
      const maxPaginas = Math.min(Math.max(Number.isFinite(maxPaginasParam) ? maxPaginasParam : 6, 1), 15);

      const [ubsLista, postosLista] = await Promise.all([
        buscarPorTipo(codigoUf, codigoMunicipio6, 2, maxPaginas),
        buscarPorTipo(codigoUf, codigoMunicipio6, 1, maxPaginas),
      ]);

      const mapaPorCnes = new Map<string, Record<string, unknown>>();

      for (const item of [...ubsLista, ...postosLista]) {
        if (item.estabelecimento_faz_atendimento_ambulatorial_sus !== "SIM") continue;

        const cnes = String(item.codigo_cnes ?? "").trim();
        const nome = (item.nome_fantasia || item.nome_razao_social || "").trim();
        if (!cnes || !nome || mapaPorCnes.has(cnes)) continue;

        const lat =
          typeof item.latitude_estabelecimento_decimo_grau === "number" &&
          Number.isFinite(item.latitude_estabelecimento_decimo_grau)
            ? item.latitude_estabelecimento_decimo_grau
            : null;
        const lon =
          typeof item.longitude_estabelecimento_decimo_grau === "number" &&
          Number.isFinite(item.longitude_estabelecimento_decimo_grau)
            ? item.longitude_estabelecimento_decimo_grau
            : null;

        mapaPorCnes.set(cnes, {
          codigo_cnes: cnes,
          codigo_ibge: codigoIbge || String(item.codigo_municipio ?? ""),
          municipio: nomeMunicipio || String(item.codigo_municipio ?? ""),
          nome,
          tipo: Number(item.codigo_tipo_unidade) === 1 ? "Posto de Saúde" : "UBS / Centro de Saúde",
          endereco: formatarEndereco(item),
          telefone: (item.numero_telefone_estabelecimento || "").trim(),
          horario: (item.descricao_turno_atendimento || "").trim(),
          latitude: lat,
          longitude: lon,
        });
      }

      const unidades = Array.from(mapaPorCnes.values()).sort((a, b) =>
        String(a.nome).localeCompare(String(b.nome), "pt-BR")
      );

      return Response.json(
        {
          fonte: "API Dados Abertos CNES / Ministério da Saúde (tempo real)",
          codigo_uf: codigoUf,
          codigo_municipio: codigoMunicipio6 || null,
          total: unidades.length,
          unidades,
        },
        { headers: corsHeaders }
      );
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : "Erro ao consultar API CNES";
      return Response.json({ erro: mensagem, unidades: [] }, { status: 502, headers: corsHeaders });
    }
  }
);

export default {
  async fetch(req: Request) {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders });
    }

    const res = await supabaseFetch(req);
    const headers = new Headers(res.headers);
    for (const [chave, valor] of Object.entries(corsHeaders)) {
      headers.set(chave, valor);
    }

    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  },
};
