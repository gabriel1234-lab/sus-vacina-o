import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AvisoLimitacoes } from './AvisoLimitacoes.jsx';
import {
  enriquecerMalhaGeoJson,
  obterRankingMenorCobertura,
} from '../utils/cobertura.js';

function obterCorFaixa(cobertura, faixas) {
  if (cobertura === null || cobertura === undefined) return '#cbd5e1';
  for (const faixa of faixas || []) {
    if (cobertura >= faixa.min && cobertura <= faixa.max) {
      return faixa.cor;
    }
  }
  return '#15803d';
}

export function MapaCobertura({ dadosCobertura, onAbrirMunicipio }) {
  const vacinas = dadosCobertura?.vacinas || [];
  const faixas = dadosCobertura?.faixas_mapa || [];
  const municipios = dadosCobertura?.municipios || [];
  const malhaBase = dadosCobertura?.malha || null;

  const [vacinaId, setVacinaId] = useState(() => vacinas[0]?.id || 'bcg');
  const [municipioFocado, setMunicipioFocado] = useState('');

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const layerRef = useRef(null);
  const markersLayerRef = useRef(null);
  const featureLayersByCodeRef = useRef(new Map());

  useEffect(() => {
    if (vacinas.length && !vacinas.some((v) => v.id === vacinaId)) {
      setVacinaId(vacinas[0].id);
    }
  }, [vacinas, vacinaId]);

  const geojson = useMemo(
    () => enriquecerMalhaGeoJson(malhaBase, municipios, vacinaId),
    [malhaBase, municipios, vacinaId]
  );

  const ranking = useMemo(
    () => obterRankingMenorCobertura(municipios, vacinaId, 10),
    [municipios, vacinaId]
  );

  const rankingPosicaoPorCodigo = useMemo(() => {
    const mapa = new Map();
    ranking.forEach((item, idx) => {
      mapa.set(item.codigo_ibge, idx + 1);
    });
    return mapa;
  }, [ranking]);

  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (!mapInstanceRef.current) {
      const map = L.map(mapContainerRef.current, {
        center: [-22.3, -42.6],
        zoom: 7,
        scrollWheelZoom: true,
      });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
      }).addTo(map);
      mapInstanceRef.current = map;
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        layerRef.current = null;
        markersLayerRef.current = null;
        featureLayersByCodeRef.current.clear();
      }
    };
  }, []);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (layerRef.current) {
      map.removeLayer(layerRef.current);
      layerRef.current = null;
    }
    if (markersLayerRef.current) {
      map.removeLayer(markersLayerRef.current);
      markersLayerRef.current = null;
    }
    featureLayersByCodeRef.current.clear();

    if (!geojson || !geojson.features || geojson.features.length === 0) return;

    const markersGroup = L.layerGroup();

    const layer = L.geoJSON(geojson, {
      style: (feature) => {
        const cob = feature.properties?.cobertura_percentual;
        const cod = feature.properties?.codigo_ibge;
        const noRanking = rankingPosicaoPorCodigo.has(cod);
        const focado = municipioFocado === cod;
        return {
          fillColor: obterCorFaixa(cob, faixas),
          weight: focado ? 3 : noRanking ? 2.2 : 1,
          opacity: 1,
          color: focado ? '#0f172a' : noRanking ? '#991b1b' : '#ffffff',
          fillOpacity: noRanking ? 0.88 : 0.72,
        };
      },
      onEachFeature: (feature, leafletLayer) => {
        const p = feature.properties || {};
        const pos = rankingPosicaoPorCodigo.get(p.codigo_ibge);
        const cobTexto =
          p.cobertura_percentual !== null && p.cobertura_percentual !== undefined
            ? `${Number(p.cobertura_percentual).toFixed(1).replace('.', ',')}%`
            : 'Sem dados';
        const metaTexto = p.meta_percentual ? ` (Meta: ${p.meta_percentual}%)` : '';
        const badgeRanking = pos ? `<div class="popup-ranking-tag">#${pos}º menor cobertura abaixo da meta</div>` : '';

        leafletLayer.bindPopup(
          `${badgeRanking}<strong>${p.nome || p.codigo_ibge}</strong><br/>` +
            `Cobertura: <strong>${cobTexto}</strong>${metaTexto}<br/>` +
            `Doses aplicadas: ${Number(p.doses_aplicadas || 0).toLocaleString('pt-BR')}<br/>` +
            `População-alvo: ${Number(p.populacao_alvo || 0).toLocaleString('pt-BR')}`
        );

        featureLayersByCodeRef.current.set(p.codigo_ibge, leafletLayer);

        if (pos) {
          const centro = leafletLayer.getBounds().getCenter();
          const icon = L.divIcon({
            className: 'pino-ranking-mapa-wrapper',
            html: `<span class="pino-ranking-mapa">${pos}º</span>`,
            iconSize: [26, 26],
            iconAnchor: [13, 13],
          });
          const marker = L.marker(centro, { icon });
          marker.bindPopup(leafletLayer.getPopup());
          marker.on('click', () => setMunicipioFocado(p.codigo_ibge));
          markersGroup.addLayer(marker);
        }
      },
    }).addTo(map);

    markersGroup.addTo(map);
    layerRef.current = layer;
    markersLayerRef.current = markersGroup;

    const bounds = layer.getBounds();
    if (bounds.isValid() && !municipioFocado) {
      map.fitBounds(bounds, { padding: [16, 16] });
    }
  }, [geojson, faixas, rankingPosicaoPorCodigo, municipioFocado]);

  function handleFocarNoMapa(codigoIbge) {
    setMunicipioFocado(codigoIbge);
    const map = mapInstanceRef.current;
    const targetLayer = featureLayersByCodeRef.current.get(codigoIbge);
    if (map && targetLayer) {
      const bounds = targetLayer.getBounds();
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [40, 40], maxZoom: 11 });
      }
      targetLayer.openPopup();
    }
  }

  const vacinaAtual = useMemo(
    () => vacinas.find((v) => v.id === vacinaId) || vacinas[0],
    [vacinas, vacinaId]
  );

  const temMalha = Boolean(geojson?.features?.length);

  return (
    <section className="painel">
      <div className="cabecalho-secao">
        <div>
          <h2>Mapa de cobertura da UF</h2>
          <p className="subtitulo">
            Distribuição municipal por faixas de cobertura e ranking dos municípios abaixo da meta
            destacados diretamente no mapa.
          </p>
        </div>
      </div>

      <AvisoLimitacoes texto={dadosCobertura?.aviso_limitacoes} />

      <div className="card-filtro">
        <div className="campo-grupo campo-crescer">
          <label htmlFor="select-vacina-mapa">Vacina exibida no mapa e no ranking</label>
          <select
            id="select-vacina-mapa"
            value={vacinaId}
            onChange={(e) => {
              setVacinaId(e.target.value);
              setMunicipioFocado('');
            }}
          >
            {vacinas.map((v) => (
              <option key={v.id} value={v.id}>
                {v.nome} (Meta: {v.meta_percentual}%)
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="layout-mapa-ranking">
        <div className="card-mapa">
          <div className="mapa-topo">
            <h3>{vacinaAtual ? vacinaAtual.nome : 'Mapa estadual'}</h3>
            {municipioFocado && (
              <button
                type="button"
                className="botao-link"
                onClick={() => {
                  setMunicipioFocado('');
                  if (mapInstanceRef.current && layerRef.current) {
                    const b = layerRef.current.getBounds();
                    if (b.isValid()) mapInstanceRef.current.fitBounds(b, { padding: [16, 16] });
                  }
                }}
              >
                Ver estado inteiro
              </button>
            )}
          </div>

          {!temMalha && (
            <div className="alerta-aviso">
              <strong>Malha GeoJSON ainda não carregada:</strong> configure{' '}
              <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_ANON_KEY</code> no{' '}
              <code>.env</code> ou garanta o arquivo <code>data/malha_uf.geojson</code>.
            </div>
          )}

          <div ref={mapContainerRef} className="leaflet-container-box" />

          <div className="legenda-mapa" aria-label="Legenda de faixas de cobertura">
            {faixas.map((f) => (
              <div key={f.id} className="item-legenda">
                <span className="cor-legenda" style={{ backgroundColor: f.cor }} />
                <span>{f.label}</span>
              </div>
            ))}
            <div className="item-legenda">
              <span className="cor-legenda" style={{ backgroundColor: '#cbd5e1' }} />
              <span>Sem dados</span>
            </div>
            <div className="item-legenda">
              <span className="pino-legenda-ranking">1º</span>
              <span>Ranking abaixo da meta</span>
            </div>
          </div>
        </div>

        <div className="card-ranking">
          <div>
            <h3>10 municípios abaixo da meta</h3>
            {vacinaAtual && (
              <p className="texto-suave">
                Municípios com cobertura inferior a {vacinaAtual.meta_percentual}% (clique para
                destacar no mapa)
              </p>
            )}
          </div>

          {ranking.length === 0 ? (
            <div className="estado-vazio">
              Nenhum município abaixo da meta com população-alvo e doses calculadas disponível.
            </div>
          ) : (
            <div className="tabela-responsiva">
              <table className="tabela-ranking">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Município</th>
                    <th>Doses / Alvo</th>
                    <th>Cobertura</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {ranking.map((item, idx) => (
                    <tr
                      key={item.codigo_ibge}
                      className={`linha-clicavel ${
                        municipioFocado === item.codigo_ibge ? 'linha-focada' : ''
                      }`}
                      onClick={() => handleFocarNoMapa(item.codigo_ibge)}
                      title="Destacar município no mapa"
                    >
                      <td>{idx + 1}º</td>
                      <td>
                        <strong>{item.nome}</strong>
                      </td>
                      <td>
                        {item.doses_aplicadas.toLocaleString('pt-BR')} /{' '}
                        {item.populacao_alvo.toLocaleString('pt-BR')}
                      </td>
                      <td>
                        <span className="pill-cobertura-baixa">
                          {item.cobertura_percentual.toFixed(1).replace('.', ',')}%
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="botao-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAbrirMunicipio(item.codigo_ibge);
                          }}
                          title="Abrir painel completo do município"
                        >
                          Detalhes &rarr;
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
