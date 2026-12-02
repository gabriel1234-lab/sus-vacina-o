import React, { useMemo, useState } from 'react';
import { AvisoLimitacoes } from './AvisoLimitacoes.jsx';

function formatarPercentual(valor) {
  if (valor === null || valor === undefined || Number.isNaN(valor)) return 'Sem dados';
  return `${valor.toFixed(1).replace('.', ',')}%`;
}

export function CoberturaMunicipio({
  dadosCobertura,
  municipioSelecionado,
  onSelecionarMunicipio,
  carregando,
  erro,
}) {
  const [busca, setBusca] = useState('');

  const municipios = dadosCobertura?.municipios || [];
  const municipiosFiltrados = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return municipios;
    return municipios.filter(
      (m) => m.nome.toLowerCase().includes(termo) || m.codigo_ibge.includes(termo)
    );
  }, [municipios, busca]);

  const municipioAtual = useMemo(() => {
    if (!municipios.length) return null;
    return (
      municipios.find((m) => m.codigo_ibge === municipioSelecionado) ||
      municipiosFiltrados[0] ||
      municipios[0]
    );
  }, [municipios, municipiosFiltrados, municipioSelecionado]);

  const listaVacinas = municipioAtual ? Object.values(municipioAtual.coberturas || {}) : [];

  return (
    <section className="painel">
      <div className="cabecalho-secao">
        <div>
          <h2>Cobertura do município</h2>
          <p className="subtitulo">
            Cálculo: <code>doses aplicadas ÷ população-alvo</code>, comparado com a meta oficial
            informada em <code>config/metas.json</code>.
            {dadosCobertura?.uf ? ` UF: ${dadosCobertura.uf}` : ''}
            {dadosCobertura?.ano ? ` • Ano: ${dadosCobertura.ano}` : ''}
          </p>
        </div>
      </div>

      <AvisoLimitacoes texto={dadosCobertura?.aviso_limitacoes} />

      {erro && <div className="alerta-erro">{erro}</div>}
      {carregando && <div className="estado-vazio">Carregando dados de cobertura...</div>}

      {!carregando && !erro && municipios.length === 0 && (
        <div className="alerta-aviso">
          <strong>Sem dados municipais carregados:</strong> configure{' '}
          <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_ANON_KEY</code> no <code>.env</code>{' '}
          e execute <code>python scripts/carga_dados.py --uf UF --ano ANO --csv raw/arquivo.csv --supabase</code>{' '}
          para popular as tabelas no Supabase.
        </div>
      )}

      {!carregando && municipios.length > 0 && (
        <>
          <div className="card-filtro">
            <div className="campo-grupo">
              <label htmlFor="busca-municipio">Filtrar município</label>
              <input
                id="busca-municipio"
                type="text"
                placeholder="Digite o nome ou código IBGE..."
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
              />
            </div>

            <div className="campo-grupo campo-crescer">
              <label htmlFor="select-municipio">Município</label>
              <select
                id="select-municipio"
                value={municipioAtual?.codigo_ibge || ''}
                onChange={(e) => onSelecionarMunicipio(e.target.value)}
              >
                {municipiosFiltrados.map((m) => (
                  <option key={m.codigo_ibge} value={m.codigo_ibge}>
                    {m.nome} ({m.codigo_ibge})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {municipioAtual && (
            <div className="grid-coberturas">
              {listaVacinas.map((item) => {
                const cob = item.cobertura_percentual;
                const meta = Number(item.meta_percentual || 95);
                const larguraBarra = cob !== null ? Math.min(Math.max(cob, 0), 100) : 0;
                const atingiuMeta = cob !== null && cob >= meta;

                return (
                  <article key={item.vacina_id} className="card-cobertura">
                    <div className="topo-cobertura">
                      <div>
                        <h3>{item.vacina_nome}</h3>
                        <p className="faixa-desc">{item.faixa_populacao_descricao}</p>
                      </div>
                      <span
                        className={`status-meta ${
                          cob === null
                            ? 'status-sem-dados'
                            : atingiuMeta
                              ? 'status-ok'
                              : 'status-abaixo'
                        }`}
                      >
                        {cob === null
                          ? 'Sem população-alvo'
                          : atingiuMeta
                            ? 'Meta atingida'
                            : 'Abaixo da meta'}
                      </span>
                    </div>

                    <div className="numeros-cobertura">
                      <div className="valor-destaque">{formatarPercentual(cob)}</div>
                      <div className="detalhe-formula">
                        <span>
                          <strong>{item.doses_aplicadas.toLocaleString('pt-BR')}</strong> doses
                          aplicadas
                        </span>
                        <span>÷</span>
                        <span>
                          <strong>{item.populacao_alvo.toLocaleString('pt-BR')}</strong> população
                          alvo
                        </span>
                      </div>
                    </div>

                    <div
                      className="barra-progresso-container"
                      role="progressbar"
                      aria-valuenow={cob ?? 0}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`Cobertura de ${item.vacina_nome}`}
                    >
                      <div
                        className={`barra-progresso-preenchimento ${
                          atingiuMeta ? 'barra-ok' : 'barra-alerta'
                        }`}
                        style={{ width: `${larguraBarra}%` }}
                      />
                      <div
                        className="marcador-meta"
                        style={{ left: `${Math.min(meta, 100)}%` }}
                        title={`Meta: ${meta}%`}
                      >
                        <span className="marcador-label">Meta {meta}%</span>
                      </div>
                    </div>

                    <p className="fonte-meta">
                      <strong>Fonte da meta:</strong> {item.fonte_meta}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
