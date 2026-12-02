export function normalizarTexto(valor) {
  return String(valor || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function correspondeVacina(registroVacina, vacinaConfig) {
  const norm = normalizarTexto(registroVacina);
  const aliases = vacinaConfig.aliases_opendatasus || [vacinaConfig.nome];
  return aliases.some((alias) => norm.includes(normalizarTexto(alias)));
}

function correspondeDose(registroDose, vacinaConfig) {
  const doses = vacinaConfig.doses_consideradas;
  if (!Array.isArray(doses) || doses.length === 0) return true;
  const norm = normalizarTexto(registroDose);
  return doses.some((d) => norm === normalizarTexto(d) || norm.includes(normalizarTexto(d)));
}

/**
 * Calcula a cobertura vacinal por município e vacina configurada:
 * cobertura (%) = (doses aplicadas / população-alvo) * 100
 */
export function calcularCoberturas({ vacinacao, populacao, config }) {
  const vacinas = config?.vacinas_painel || [];
  const municipiosIbge = populacao?.municipios || [];
  const registros = vacinacao?.registros || [];

  const mapaMunicipios = new Map();

  for (const mun of municipiosIbge) {
    const cod = String(mun.codigo_ibge);
    mapaMunicipios.set(cod, {
      codigo_ibge: cod,
      nome: mun.nome,
      faixas: mun.faixas || {},
      dosesPorVacina: Object.fromEntries(vacinas.map((v) => [v.id, 0])),
    });
  }

  for (const reg of registros) {
    const cod = String(reg.municipio_ibge || '');
    if (!cod) continue;

    if (!mapaMunicipios.has(cod)) {
      mapaMunicipios.set(cod, {
        codigo_ibge: cod,
        nome: reg.municipio_nome || cod,
        faixas: {},
        dosesPorVacina: Object.fromEntries(vacinas.map((v) => [v.id, 0])),
      });
    }

    const munEntry = mapaMunicipios.get(cod);
    for (const vac of vacinas) {
      if (correspondeVacina(reg.vacina, vac) && correspondeDose(reg.dose, vac)) {
        munEntry.dosesPorVacina[vac.id] += Number(reg.doses_aplicadas || 0);
      }
    }
  }

  const resultado = [];
  for (const mun of mapaMunicipios.values()) {
    const coberturas = {};
    for (const vac of vacinas) {
      const dosesAplicadas = mun.dosesPorVacina[vac.id] || 0;
      const popAlvo = Number(mun.faixas?.[vac.faixa_populacao_chave] || 0);
      const coberturaPercentual =
        popAlvo > 0 ? Number(((dosesAplicadas / popAlvo) * 100).toFixed(2)) : null;

      coberturas[vac.id] = {
        vacina_id: vac.id,
        vacina_nome: vac.nome,
        doses_aplicadas: dosesAplicadas,
        populacao_alvo: popAlvo,
        faixa_populacao_descricao: vac.faixa_populacao_descricao,
        cobertura_percentual: coberturaPercentual,
        meta_percentual: vac.meta_percentual,
        fonte_meta: vac.fonte_meta,
      };
    }

    resultado.push({
      codigo_ibge: mun.codigo_ibge,
      nome: mun.nome,
      coberturas,
    });
  }

  resultado.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  return resultado;
}

export function obterRankingMenorCobertura(municipiosCalculados, vacinaId, limite = 10) {
  return municipiosCalculados
    .map((m) => {
      const item = m.coberturas?.[vacinaId];
      if (!item || item.cobertura_percentual === null || item.populacao_alvo <= 0) {
        return null;
      }
      if (
        typeof item.meta_percentual === 'number' &&
        item.cobertura_percentual >= item.meta_percentual
      ) {
        return null;
      }
      return {
        codigo_ibge: m.codigo_ibge,
        nome: m.nome,
        ...item,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.cobertura_percentual - b.cobertura_percentual)
    .slice(0, limite);
}

export function enriquecerMalhaGeoJson(malha, municipiosCalculados, vacinaId) {
  const porCodigo = new Map((municipiosCalculados || []).map((m) => [m.codigo_ibge, m]));
  const features = (malha?.features || []).map((feat) => {
    const cod = String(feat.properties?.codigo_ibge || feat.properties?.codarea || '');
    const dadosMun = porCodigo.get(cod);
    const cob = dadosMun?.coberturas?.[vacinaId] || null;
    return {
      ...feat,
      properties: {
        ...feat.properties,
        codigo_ibge: cod,
        nome: dadosMun?.nome || feat.properties?.nome || cod,
        cobertura_percentual: cob?.cobertura_percentual ?? null,
        doses_aplicadas: cob?.doses_aplicadas ?? 0,
        populacao_alvo: cob?.populacao_alvo ?? 0,
        meta_percentual: cob?.meta_percentual ?? null,
      },
    };
  });

  return {
    type: 'FeatureCollection',
    features,
  };
}
