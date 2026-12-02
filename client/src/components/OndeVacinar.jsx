import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { buscarUnidadesTempoRealMunicipio, carregarUnidades } from '../services/dadosService.js';

function calcularDistanciaKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return 6371 * c;
}

function formatarDistancia(km) {
  if (km === null || km === undefined || Number.isNaN(km)) return '';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1).replace('.', ',')} km`;
}

export function OndeVacinar({ municipioPadrao = '' }) {
  const [dados, setDados] = useState({ onde_vacinar: {}, unidades: [] });
  const [carregando, setCarregando] = useState(true);
  const [busca, setBusca] = useState('');
  const [municipioFiltro, setMunicipioFiltro] = useState(municipioPadrao || 'TODOS');
  const [pontoRef, setPontoRef] = useState(null); // { lat, lon, origem }
  const [geoStatus, setGeoStatus] = useState('');
  const [erro, setErro] = useState('');
  const [unidadeAtivaCnes, setUnidadeAtivaCnes] = useState('');
  const [tempoRealCache, setTempoRealCache] = useState({});
  const consultadosRef = useRef(new Set());

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersLayerRef = useRef(null);
  const refLayerRef = useRef(null);
  const markerPorChaveRef = useRef(new Map());

  useEffect(() => {
    let ativo = true;
    async function carregar() {
      try {
        const res = await carregarUnidades();
        if (ativo) {
          setDados(res);
          if (!municipioPadrao && res.unidades?.length) {
            setMunicipioFiltro('TODOS');
          }
        }
      } catch (err) {
        if (ativo) setErro(err.message);
      } finally {
        if (ativo) setCarregando(false);
      }
    }
    carregar();
    return () => {
      ativo = false;
    };
  }, [municipioPadrao]);

  useEffect(() => {
    if (municipioPadrao && !pontoRef) {
      setMunicipioFiltro(municipioPadrao);
    }
  }, [municipioPadrao, pontoRef]);

  const links = dados.onde_vacinar?.links_oficiais || [];
  const unidades = dados.unidades || [];

  const municipiosDisponiveis = useMemo(() => {
    const mapa = new Map();
    for (const u of unidades) {
      const cod = String(u.codigo_ibge || u.municipio || '');
      if (!cod) continue;
      const atual = mapa.get(cod) || { codigo: cod, nome: u.municipio || cod, total: 0 };
      atual.total += 1;
      mapa.set(cod, atual);
    }
    return [...mapa.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }, [unidades]);

  useEffect(() => {
    if (!municipioFiltro || municipioFiltro === 'TODOS' || unidades.length === 0) return;
    if (consultadosRef.current.has(municipioFiltro)) return;

    consultadosRef.current.add(municipioFiltro);
    const munObj = municipiosDisponiveis.find((m) => m.codigo === municipioFiltro);
    let ativo = true;

    buscarUnidadesTempoRealMunicipio({
      codigoIbge: municipioFiltro,
      nomeMunicipio: munObj?.nome || '',
    }).then((res) => {
      if (ativo && res?.unidades?.length) {
        setTempoRealCache((prev) => ({
          ...prev,
          [municipioFiltro]: res,
        }));
      }
    });

    return () => {
      ativo = false;
    };
  }, [municipioFiltro, municipiosDisponiveis, unidades.length]);

  const dadosTempoRealAtivo =
    municipioFiltro !== 'TODOS' ? tempoRealCache[municipioFiltro] || null : null;

  const unidadesBase = useMemo(() => {
    if (dadosTempoRealAtivo?.unidades?.length) {
      return dadosTempoRealAtivo.unidades;
    }
    return unidades;
  }, [dadosTempoRealAtivo, unidades]);

  const unidadesFiltradas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    const filtradas = unidadesBase.filter((u) => {
      if (municipioFiltro !== 'TODOS') {
        const cod = String(u.codigo_ibge || u.municipio || '');
        if (cod !== municipioFiltro) return false;
      }
      if (!termo) return true;
      return (
        (u.nome || '').toLowerCase().includes(termo) ||
        (u.municipio || '').toLowerCase().includes(termo) ||
        (u.endereco || '').toLowerCase().includes(termo) ||
        (u.codigo_cnes || '').toLowerCase().includes(termo)
      );
    });

    const comDistancia = filtradas.map((u) => {
      const temCoord =
        typeof u.latitude === 'number' &&
        typeof u.longitude === 'number' &&
        !Number.isNaN(u.latitude) &&
        !Number.isNaN(u.longitude);

      const distanciaKm =
        pontoRef && temCoord
          ? calcularDistanciaKm(pontoRef.lat, pontoRef.lon, u.latitude, u.longitude)
          : null;

      return { ...u, temCoord, distanciaKm };
    });

    if (pontoRef) {
      comDistancia.sort((a, b) => {
        if (a.distanciaKm === null && b.distanciaKm === null) return 0;
        if (a.distanciaKm === null) return 1;
        if (b.distanciaKm === null) return -1;
        return a.distanciaKm - b.distanciaKm;
      });
    }

    return comDistancia;
  }, [unidadesBase, busca, municipioFiltro, pontoRef]);

  const unidadesExibidas = useMemo(() => unidadesFiltradas.slice(0, 60), [unidadesFiltradas]);

  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (!mapInstanceRef.current) {
      const map = L.map(mapContainerRef.current, {
        center: [-22.9068, -43.1729],
        zoom: 9,
        scrollWheelZoom: true,
      });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
      }).addTo(map);

      map.on('click', (e) => {
        setPontoRef({
          lat: e.latlng.lat,
          lon: e.latlng.lng,
          origem: 'mapa',
        });
        setGeoStatus('Ponto selecionado no mapa — unidades ordenadas por proximidade.');
      });

      mapInstanceRef.current = map;
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        markersLayerRef.current = null;
        refLayerRef.current = null;
        markerPorChaveRef.current.clear();
      }
    };
  }, []);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (markersLayerRef.current) {
      map.removeLayer(markersLayerRef.current);
      markersLayerRef.current = null;
    }
    if (refLayerRef.current) {
      map.removeLayer(refLayerRef.current);
      refLayerRef.current = null;
    }
    markerPorChaveRef.current.clear();

    const group = L.layerGroup();
    const coordsBounds = [];

    if (pontoRef) {
      const refMarker = L.circleMarker([pontoRef.lat, pontoRef.lon], {
        radius: 9,
        color: '#0f172a',
        weight: 3,
        fillColor: '#f59e0b',
        fillOpacity: 1,
      }).bindPopup(
        pontoRef.origem === 'gps' ? '<strong>Sua localização atual</strong>' : '<strong>Ponto de referência selecionado</strong>'
      );
      const refGroup = L.layerGroup([refMarker]).addTo(map);
      refLayerRef.current = refGroup;
      coordsBounds.push([pontoRef.lat, pontoRef.lon]);
    }

    for (const u of unidadesExibidas) {
      if (!u.temCoord) continue;
      const chave = u.codigo_cnes || `${u.nome}-${u.latitude}-${u.longitude}`;
      const selecionada = unidadeAtivaCnes === chave;

      const marker = L.circleMarker([u.latitude, u.longitude], {
        radius: selecionada ? 10 : 7,
        color: selecionada ? '#0f172a' : '#ffffff',
        weight: selecionada ? 3 : 2,
        fillColor: u.tipo === 'Posto de Saúde' ? '#0284c7' : '#0f766e',
        fillOpacity: 0.92,
      });

      const distHtml =
        u.distanciaKm !== null
          ? `<br/>Distância: <strong>${formatarDistancia(u.distanciaKm)}</strong>`
          : '';
      marker.bindPopup(
        `<strong>${u.nome}</strong><br/>` +
          `${u.tipo ? `${u.tipo} • ` : ''}${u.municipio || ''}` +
          `${u.endereco ? `<br/>${u.endereco}` : ''}` +
          `${u.horario ? `<br/>Horário: ${u.horario}` : ''}` +
          `${u.telefone ? `<br/>Telefone: ${u.telefone}` : ''}` +
          `${u.codigo_cnes ? `<br/>CNES: ${u.codigo_cnes}` : ''}` +
          distHtml
      );

      marker.on('click', () => setUnidadeAtivaCnes(chave));
      group.addLayer(marker);
      markerPorChaveRef.current.set(chave, marker);
      coordsBounds.push([u.latitude, u.longitude]);
    }

    group.addTo(map);
    markersLayerRef.current = group;

    if (coordsBounds.length > 0 && !unidadeAtivaCnes) {
      const bounds = L.latLngBounds(coordsBounds);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [28, 28], maxZoom: 13 });
      }
    }
  }, [unidadesExibidas, pontoRef, unidadeAtivaCnes]);

  function handleUsarLocalizacao() {
    if (!navigator.geolocation) {
      setGeoStatus('Geolocalização não disponível neste navegador. Clique no mapa ou escolha um município.');
      return;
    }

    setGeoStatus('Obtendo sua localização...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPontoRef({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          origem: 'gps',
        });
        setMunicipioFiltro('TODOS');
        setUnidadeAtivaCnes('');
        setGeoStatus('Localização obtida — exibindo estabelecimentos mais próximos.');
      },
      () => {
        setGeoStatus('Não foi possível acessar sua localização. Clique no mapa para definir um ponto ou filtre por município.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  function handleFocarUnidade(u) {
    const chave = u.codigo_cnes || `${u.nome}-${u.latitude}-${u.longitude}`;
    setUnidadeAtivaCnes(chave);
    const map = mapInstanceRef.current;
    const marker = markerPorChaveRef.current.get(chave);
    if (map && u.temCoord) {
      map.setView([u.latitude, u.longitude], 15, { animate: true });
      if (marker) marker.openPopup();
    }
  }

  return (
    <section className="painel">
      <div className="cabecalho-secao">
        <div>
          <h2>Onde vacinar</h2>
          <p className="subtitulo">
            Estabelecimentos de saúde do SUS (CNES) com busca por município, geolocalização e
            ordenação por proximidade.
          </p>
        </div>
      </div>

      {erro && <div className="alerta-erro">{erro}</div>}

      <div className="card-filtro">
        <div className="campo-grupo">
          <label htmlFor="filtro-municipio-unidade">Município</label>
          <select
            id="filtro-municipio-unidade"
            value={municipioFiltro}
            onChange={(e) => {
              setMunicipioFiltro(e.target.value);
              setUnidadeAtivaCnes('');
            }}
          >
            <option value="TODOS">Todos os municípios ({unidades.length})</option>
            {municipiosDisponiveis.map((m) => (
              <option key={m.codigo} value={m.codigo}>
                {m.nome} ({m.total})
              </option>
            ))}
          </select>
        </div>

        <div className="campo-grupo campo-crescer">
          <label htmlFor="busca-unidade">Buscar estabelecimento, bairro ou CNES</label>
          <input
            id="busca-unidade"
            type="text"
            placeholder="Ex.: Clínica da Família, Centro, 2269783..."
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
        </div>

        <div className="acoes-proximidade">
          <button
            type="button"
            className="botao-primario"
            onClick={handleUsarLocalizacao}
          >
            Usar minha localização
          </button>
          {pontoRef && (
            <button
              type="button"
              className="botao-secundario"
              onClick={() => {
                setPontoRef(null);
                setGeoStatus('');
              }}
            >
              Limpar ponto
            </button>
          )}
        </div>
      </div>

      {geoStatus && <div className="selo-privacidade">{geoStatus}</div>}

      <div className="layout-unidades">
        <div className="card-mapa">
          <div className="mapa-topo">
            <h3>Mapa de estabelecimentos ({unidadesFiltradas.length} encontrados)</h3>
            <span className="texto-suave">Clique no mapa para ordenar pela distância</span>
          </div>
          <div ref={mapContainerRef} className="leaflet-container-box" />
          <div className="legenda-mapa">
            <div className="item-legenda">
              <span className="cor-legenda" style={{ backgroundColor: '#0f766e', borderRadius: '50%' }} />
              <span>UBS / Centro de Saúde</span>
            </div>
            <div className="item-legenda">
              <span className="cor-legenda" style={{ backgroundColor: '#0284c7', borderRadius: '50%' }} />
              <span>Posto de Saúde</span>
            </div>
            {pontoRef && (
              <div className="item-legenda">
                <span className="cor-legenda" style={{ backgroundColor: '#f59e0b', borderRadius: '50%' }} />
                <span>Ponto de referência</span>
              </div>
            )}
          </div>
        </div>

        <div className="bloco-unidades-lista">
          <div className="barra-titulo-lista">
            <h3>
              {pontoRef ? 'Unidades mais próximas' : 'Estabelecimentos cadastrados'}{' '}
              <span className="contador-pill">{unidadesFiltradas.length}</span>
            </h3>
            {dadosTempoRealAtivo ? (
              <span className="texto-suave">CNES em tempo real</span>
            ) : (
              unidadesFiltradas.length > 60 && (
                <span className="texto-suave">Exibindo os 60 primeiros resultados</span>
              )
            )}
          </div>

          {carregando ? (
            <div className="estado-vazio">Carregando estabelecimentos de saúde...</div>
          ) : unidadesExibidas.length === 0 ? (
            <div className="estado-vazio">
              Nenhum estabelecimento encontrado para os filtros informados.
            </div>
          ) : (
            <div className="lista-unidades-scroll">
              {unidadesExibidas.map((u, idx) => {
                const chave = u.codigo_cnes || `${u.nome}-${idx}`;
                return (
                  <article
                    key={chave}
                    className={`card-unidade ${
                      unidadeAtivaCnes === chave ? 'card-unidade-ativa' : ''
                    } ${u.temCoord ? 'linha-clicavel' : ''}`}
                    onClick={() => u.temCoord && handleFocarUnidade(u)}
                  >
                    <div className="topo-unidade">
                      <h4>{u.nome}</h4>
                      {u.distanciaKm !== null ? (
                        <span className="badge-distancia">{formatarDistancia(u.distanciaKm)}</span>
                      ) : (
                        u.tipo && <span className="badge-dose">{u.tipo}</span>
                      )}
                    </div>
                    {u.municipio && (
                      <p className="unidade-municipio">
                        {u.municipio}
                        {u.codigo_cnes ? ` • CNES ${u.codigo_cnes}` : ''}
                      </p>
                    )}
                    {u.endereco && <p>{u.endereco}</p>}
                    {u.horario && <p className="texto-suave">Horário: {u.horario}</p>}
                    {u.telefone && <p className="texto-suave">Telefone: {u.telefone}</p>}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="grid-links-oficiais">
        {links.map((link) => (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="card-link-oficial"
          >
            <h3>{link.nome}</h3>
            <p>{link.descricao}</p>
            <span className="cta-externo">Abrir busca oficial &rarr;</span>
          </a>
        ))}
      </div>
    </section>
  );
}
