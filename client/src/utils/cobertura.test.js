import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcularCoberturas,
  enriquecerMalhaGeoJson,
  obterRankingMenorCobertura,
} from './cobertura.js';

const configExemplo = {
  vacinas_painel: [
    {
      id: 'bcg',
      nome: 'BCG',
      aliases_opendatasus: ['BCG'],
      doses_consideradas: ['DOSE UNICA', 'DU'],
      faixa_populacao_chave: 'menor_1_ano',
      faixa_populacao_descricao: 'Menores de 1 ano',
      meta_percentual: 90,
      fonte_meta: 'PNI / MS',
    },
  ],
};

test('calcularCoberturas calcula cobertura = doses / populacao_alvo * 100', () => {
  const populacao = {
    municipios: [
      { codigo_ibge: '3550308', nome: 'São Paulo', faixas: { menor_1_ano: 200 } },
      { codigo_ibge: '3509502', nome: 'Campinas', faixas: { menor_1_ano: 100 } },
    ],
  };
  const vacinacao = {
    registros: [
      {
        municipio_ibge: '3550308',
        municipio_nome: 'São Paulo',
        vacina: 'BCG',
        dose: 'Dose Única',
        doses_aplicadas: 180,
      },
      {
        municipio_ibge: '3509502',
        municipio_nome: 'Campinas',
        vacina: 'BCG',
        dose: 'DU',
        doses_aplicadas: 45,
      },
    ],
  };

  const resultado = calcularCoberturas({ vacinacao, populacao, config: configExemplo });
  assert.equal(resultado.length, 2);

  const campinas = resultado.find((m) => m.codigo_ibge === '3509502');
  const sp = resultado.find((m) => m.codigo_ibge === '3550308');

  assert.equal(campinas.coberturas.bcg.cobertura_percentual, 45);
  assert.equal(sp.coberturas.bcg.cobertura_percentual, 90);

  const geo = enriquecerMalhaGeoJson(
    {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { codarea: '3509502' }, geometry: null }],
    },
    resultado,
    'bcg'
  );
  assert.equal(geo.features[0].properties.cobertura_percentual, 45);
});

test('obterRankingMenorCobertura ordena do menor para o maior e respeita limite', () => {
  const municipios = Array.from({ length: 12 }, (_, idx) => ({
    codigo_ibge: String(1000000 + idx),
    nome: `Município ${idx}`,
    coberturas: {
      bcg: {
        vacina_id: 'bcg',
        doses_aplicadas: (idx + 1) * 5,
        populacao_alvo: 100,
        cobertura_percentual: (idx + 1) * 5,
      },
    },
  }));

  const ranking = obterRankingMenorCobertura(municipios, 'bcg', 10);
  assert.equal(ranking.length, 10);
  assert.equal(ranking[0].cobertura_percentual, 5);
  assert.equal(ranking[9].cobertura_percentual, 50);
});

test('obterRankingMenorCobertura inclui apenas municipios abaixo da meta quando informada', () => {
  const municipios = [
    {
      codigo_ibge: '1',
      nome: 'Abaixo A',
      coberturas: {
        bcg: { vacina_id: 'bcg', doses_aplicadas: 40, populacao_alvo: 100, cobertura_percentual: 40, meta_percentual: 90 },
      },
    },
    {
      codigo_ibge: '2',
      nome: 'Na Meta',
      coberturas: {
        bcg: { vacina_id: 'bcg', doses_aplicadas: 90, populacao_alvo: 100, cobertura_percentual: 90, meta_percentual: 90 },
      },
    },
    {
      codigo_ibge: '3',
      nome: 'Acima Meta',
      coberturas: {
        bcg: { vacina_id: 'bcg', doses_aplicadas: 98, populacao_alvo: 100, cobertura_percentual: 98, meta_percentual: 90 },
      },
    },
  ];

  const ranking = obterRankingMenorCobertura(municipios, 'bcg', 10);
  assert.equal(ranking.length, 1);
  assert.equal(ranking[0].codigo_ibge, '1');
});
