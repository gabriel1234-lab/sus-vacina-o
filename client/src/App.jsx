import React, { useEffect, useState } from 'react';
import { MinhaFamilia } from './components/MinhaFamilia.jsx';
import { CoberturaMunicipio } from './components/CoberturaMunicipio.jsx';
import { MapaCobertura } from './components/MapaCobertura.jsx';
import { OndeVacinar } from './components/OndeVacinar.jsx';
import { carregarCalendario, carregarDadosPainel } from './services/dadosService.js';

const ABAS = [
  { id: 'familia', label: 'Minha família' },
  { id: 'cobertura', label: 'Cobertura do município' },
  { id: 'mapa', label: 'Mapa da UF e Ranking' },
  { id: 'onde', label: 'Onde vacinar' },
];

export default function App() {
  const [abaAtiva, setAbaAtiva] = useState('familia');
  const [calendario, setCalendario] = useState([]);
  const [calendarioCarregado, setCalendarioCarregado] = useState(false);
  const [erroCalendario, setErroCalendario] = useState('');

  const [dadosCobertura, setDadosCobertura] = useState(null);
  const [carregandoCobertura, setCarregandoCobertura] = useState(true);
  const [erroCobertura, setErroCobertura] = useState('');
  const [municipioSelecionado, setMunicipioSelecionado] = useState('');

  useEffect(() => {
    let ativo = true;

    async function carregarIniciais() {
      try {
        const resCal = await carregarCalendario();
        if (ativo) {
          setCalendario(resCal.itens || []);
          setCalendarioCarregado(Boolean(resCal.carregado));
        }
      } catch (err) {
        if (ativo) setErroCalendario(err.message);
      }

      try {
        const resCob = await carregarDadosPainel();
        if (ativo) {
          setDadosCobertura(resCob);
          if (resCob.municipios?.length) {
            setMunicipioSelecionado(resCob.municipios[0].codigo_ibge);
          }
        }
      } catch (err) {
        if (ativo) setErroCobertura(err.message);
      } finally {
        if (ativo) setCarregandoCobertura(false);
      }
    }

    carregarIniciais();
    return () => {
      ativo = false;
    };
  }, []);

  function handleAbrirMunicipio(codigoIbge) {
    setMunicipioSelecionado(codigoIbge);
    setAbaAtiva('cobertura');
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-conteudo">
          <div className="marca">
            <span className="marca-selo" aria-hidden="true">
              +
            </span>
            <div>
              <h1>Caderneta Viva</h1>
              <p>Calendário vacinal por idade e cobertura municipal</p>
            </div>
          </div>

          <nav className="nav-abas" aria-label="Telas principais">
            {ABAS.map((aba) => (
              <button
                key={aba.id}
                type="button"
                className={`aba-btn ${abaAtiva === aba.id ? 'aba-ativa' : ''}`}
                onClick={() => setAbaAtiva(aba.id)}
              >
                {aba.label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="app-main">
        {abaAtiva === 'familia' && (
          <MinhaFamilia
            calendario={calendario}
            carregado={calendarioCarregado}
            erro={erroCalendario}
          />
        )}

        {abaAtiva === 'cobertura' && (
          <CoberturaMunicipio
            dadosCobertura={dadosCobertura}
            municipioSelecionado={municipioSelecionado}
            onSelecionarMunicipio={setMunicipioSelecionado}
            carregando={carregandoCobertura}
            erro={erroCobertura}
          />
        )}

        {abaAtiva === 'mapa' && (
          <MapaCobertura
            dadosCobertura={dadosCobertura}
            onAbrirMunicipio={handleAbrirMunicipio}
          />
        )}

        {abaAtiva === 'onde' && (
          <OndeVacinar municipioPadrao={municipioSelecionado} />
        )}
      </main>

      <footer className="app-footer">
        <p>
          Caderneta Viva • Apoio a famílias e agentes de saúde • Sem login e sem carteira individual
          • Dados públicos agregados (OpenDataSUS, IBGE e Supabase)
        </p>
      </footer>
    </div>
  );
}
