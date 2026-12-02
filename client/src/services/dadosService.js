import metasConfig from '../../../config/metas.json';
import calendarioLocal from '../../../data/calendario.json';
import unidadesLocal from '../../../data/unidades.json';
import populacaoLocal from '../../../data/populacao_ibge.json';
import vacinacaoLocal from '../../../data/vacinacao_agregada.json';
import malhaLocalRaw from '../../../data/malha_uf.geojson?raw';
import { calcularCoberturas } from '../utils/cobertura.js';

let malhaLocalCache = null;
function obterMalhaLocal() {
  if (!malhaLocalCache) {
    try {
      malhaLocalCache = JSON.parse(malhaLocalRaw);
    } catch {
      malhaLocalCache = { type: 'FeatureCollection', features: [] };
    }
  }
  return malhaLocalCache;
}

export function obterConfigSupabase() {
  const url = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const ativo =
    Boolean(url) &&
    Boolean(anonKey) &&
    !url.includes('seu-projeto.supabase.co') &&
    !anonKey.includes('sua-anon-key');

  return { ativo, url, anonKey };
}

async function consultarTabelaSupabase(tabela, query = '') {
  const { ativo, url, anonKey } = obterConfigSupabase();
  if (!ativo) return null;

  const pageSize = 1000;
  let offset = 0;
  const acumulado = [];

  while (true) {
    const separador = query ? `?${query}` : '';
    const headers = {
      apikey: anonKey,
      Accept: 'application/json',
      Range: `${offset}-${offset + pageSize - 1}`,
      'Range-Unit': 'items',
    };
    // Chaves modernas (sb_publishable_...) não são JWT; apenas chaves legacy (eyJ...) usam Bearer.
    if (anonKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${anonKey}`;
    }

    const resp = await fetch(`${url}/rest/v1/${tabela}${separador}`, { headers });

    if (!resp.ok) {
      const msg = await resp.text();
      throw new Error(`Erro ao consultar Supabase (${tabela}): ${resp.status} ${msg}`);
    }

    const lote = await resp.json();
    if (!Array.isArray(lote) || lote.length === 0) break;
    acumulado.push(...lote);
    if (lote.length < pageSize) break;
    offset += pageSize;
  }

  return acumulado;
}

export async function carregarCalendario() {
  const { ativo } = obterConfigSupabase();
  if (ativo) {
    try {
      const rows = await consultarTabelaSupabase(
        'calendario_vacinal',
        'select=vacina,idade_meses_inicio,doses,observacao&order=idade_meses_inicio.asc'
      );
      if (rows && rows.length > 0) {
        const itens = rows.map((c) => ({
          vacina: c.vacina,
          idade_meses_inicio: Number(c.idade_meses_inicio),
          doses: c.doses,
          'observação': c.observacao || '',
        }));
        return { itens, carregado: true, origem: 'supabase' };
      }
    } catch (err) {
      console.warn('Falha ao consultar calendario no Supabase, usando fallback local:', err);
    }
  }

  const ordenado = Array.isArray(calendarioLocal)
    ? [...calendarioLocal].sort(
        (a, b) => Number(a.idade_meses_inicio ?? 0) - Number(b.idade_meses_inicio ?? 0)
      )
    : [];

  return {
    itens: ordenado,
    carregado: ordenado.length > 0,
    origem: 'local',
  };
}

export async function carregarDadosPainel() {
  const { ativo } = obterConfigSupabase();
  let populacao = populacaoLocal || { uf: metasConfig.uf || null, municipios: [] };
  let vacinacao = vacinacaoLocal || { uf: metasConfig.uf || null, ano: metasConfig.ano || null, registros: [] };
  let malha = obterMalhaLocal();
  let origem = 'local';

  if (ativo) {
    try {
      const filtroUf = metasConfig.uf ? `&uf=eq.${encodeURIComponent(metasConfig.uf)}` : '';
      const filtroAno = metasConfig.ano ? `&ano=eq.${encodeURIComponent(metasConfig.ano)}` : '';
      const [municipiosRows, vacinacaoRows, malhasRows] = await Promise.all([
        consultarTabelaSupabase('municipios_ibge', `select=*${filtroUf}`),
        consultarTabelaSupabase('vacinacao_agregada', `select=*${filtroUf}${filtroAno}`),
        consultarTabelaSupabase('malhas_uf', `select=uf,geojson${filtroUf}`),
      ]);

      if (municipiosRows && municipiosRows.length > 0) {
        populacao = {
          uf: municipiosRows[0].uf,
          municipios: municipiosRows.map((m) => ({
            codigo_ibge: String(m.codigo_ibge),
            nome: m.nome,
            faixas: {
              total: Number(m.pop_total || 0),
              '0_a_4_anos': Number(m.pop_0_a_4_anos || 0),
              menor_1_ano: Number(m.pop_menor_1_ano || 0),
              '1_ano': Number(m.pop_1_ano || 0),
            },
          })),
        };
        origem = 'supabase';
      }

      if (vacinacaoRows && vacinacaoRows.length > 0) {
        vacinacao = {
          uf: vacinacaoRows[0].uf,
          ano: vacinacaoRows[0].ano || null,
          registros: vacinacaoRows.map((r) => ({
            municipio_ibge: String(r.municipio_ibge),
            municipio_nome: r.municipio_nome,
            vacina: r.vacina,
            dose: r.dose,
            doses_aplicadas: Number(r.doses_aplicadas || 0),
          })),
        };
        origem = 'supabase';
      }

      if (malhasRows && malhasRows.length > 0 && malhasRows[0].geojson) {
        malha = malhasRows[0].geojson;
        origem = 'supabase';
      }
    } catch (err) {
      console.warn('Falha ao consultar dados do painel no Supabase, usando fallback local:', err);
    }
  }

  const municipios = calcularCoberturas({ vacinacao, populacao, config: metasConfig });

  return {
    supabaseConfigurado: ativo,
    origem,
    uf: vacinacao.uf || populacao.uf || metasConfig.uf || null,
    ano: vacinacao.ano || metasConfig.ano || null,
    aviso_limitacoes: metasConfig.aviso_limitacoes,
    vacinas: metasConfig.vacinas_painel || [],
    faixas_mapa: metasConfig.faixas_mapa || [],
    municipios,
    malha,
  };
}

export async function carregarUnidades() {
  const { ativo } = obterConfigSupabase();
  let unidades = Array.isArray(unidadesLocal) ? unidadesLocal : [];

  if (ativo) {
    try {
      const rows = await consultarTabelaSupabase('unidades_vacinacao', 'select=*');
      if (rows && rows.length > 0) {
        unidades = rows;
      }
    } catch (err) {
      console.warn('Falha ao consultar unidades no Supabase, usando fallback local:', err);
    }
  }

  return {
    onde_vacinar: metasConfig.onde_vacinar || {},
    unidades,
  };
}

export async function buscarUnidadesTempoRealMunicipio({
  codigoIbge,
  nomeMunicipio = '',
  codigoUf = '33',
}) {
  const { ativo, url, anonKey } = obterConfigSupabase();
  if (!ativo || !codigoIbge || codigoIbge === 'TODOS') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const headers = {
      apikey: anonKey,
      'Content-Type': 'application/json',
    };
    if (anonKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${anonKey}`;
    }

    const resp = await fetch(`${url}/functions/v1/cnes-unidades`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        codigo_uf: codigoUf,
        codigo_municipio: String(codigoIbge),
        nome_municipio: nomeMunicipio,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      return null;
    }

    const payload = await resp.json();
    if (!Array.isArray(payload?.unidades) || payload.unidades.length === 0) {
      return null;
    }

    return {
      fonte: payload.fonte || 'API CNES (tempo real)',
      unidades: payload.unidades,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
