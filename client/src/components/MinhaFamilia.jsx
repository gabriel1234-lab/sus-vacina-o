import React, { useMemo, useState } from 'react';
import { filtrarVacinasEsperadas, formatarIdadeMeses } from '../utils/calendario.js';

export function MinhaFamilia({ calendario, carregado, erro }) {
  // Estado mantido exclusivamente em memória no navegador: nunca é enviado nem gravado.
  const [dataNascimento, setDataNascimento] = useState('');
  const [mostrarFuturas, setMostrarFuturas] = useState(false);

  const hojeIso = useMemo(() => {
    const d = new Date();
    const ano = d.getFullYear();
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${ano}-${mes}-${dia}`;
  }, []);

  const resultado = useMemo(
    () => filtrarVacinasEsperadas(calendario, dataNascimento),
    [calendario, dataNascimento]
  );

  const dataInvalida = Boolean(dataNascimento) && resultado.idadeMeses === null;

  return (
    <section className="painel">
      <div className="cabecalho-secao">
        <div>
          <h2>Minha família</h2>
          <p className="subtitulo">
            Informe a data de nascimento para consultar, em ordem de idade, as vacinas esperadas até
            hoje pelo Calendário Nacional de Vacinação.
          </p>
        </div>
        <div className="selo-privacidade" role="status">
          <strong>Processamento 100% local:</strong> a data de nascimento nunca sai do seu navegador
          nem é salva.
        </div>
      </div>

      {erro && <div className="alerta-erro">{erro}</div>}

      {!erro && !carregado && (
        <div className="alerta-aviso">
          <strong>Calendário aguardando dados oficiais:</strong> o arquivo{' '}
          <code>data/calendario.json</code> ainda está vazio. Preencha-o exclusivamente a partir do
          texto oficial do Calendário Nacional de Vacinação do Ministério da Saúde.
        </div>
      )}

      <form
        className="card-filtro"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <div className="campo-grupo">
          <label htmlFor="campo-data-nascimento">Data de nascimento</label>
          <input
            id="campo-data-nascimento"
            type="date"
            max={hojeIso}
            value={dataNascimento}
            onChange={(e) => setDataNascimento(e.target.value)}
          />
        </div>

        {dataNascimento && (
          <button
            type="button"
            className="botao-secundario"
            onClick={() => setDataNascimento('')}
          >
            Limpar data
          </button>
        )}

        {resultado.idadeMeses !== null && (
          <div className="resumo-idade">
            <span className="resumo-label">Idade calculada hoje</span>
            <strong className="resumo-valor">
              {formatarIdadeMeses(resultado.idadeMeses)} ({resultado.idadeMeses}{' '}
              {resultado.idadeMeses === 1 ? 'mês' : 'meses'})
            </strong>
          </div>
        )}
      </form>

      {dataInvalida && (
        <div className="alerta-erro">
          Informe uma data de nascimento válida e anterior ou igual à data de hoje.
        </div>
      )}

      {resultado.idadeMeses !== null && carregado && (
        <div className="bloco-resultados">
          <div className="barra-titulo-lista">
            <h3>
              Vacinas esperadas até hoje{' '}
              <span className="contador-pill">{resultado.esperadas.length}</span>
            </h3>
            {resultado.futuras.length > 0 && (
              <button
                type="button"
                className="botao-link"
                onClick={() => setMostrarFuturas((prev) => !prev)}
              >
                {mostrarFuturas
                  ? 'Ocultar próximas idades'
                  : `Ver próximas idades (${resultado.futuras.length})`}
              </button>
            )}
          </div>

          {resultado.esperadas.length === 0 ? (
            <div className="estado-vazio">
              Nenhuma vacina encontrada para a idade informada no calendário carregado.
            </div>
          ) : (
            <ol className="timeline-vacinas">
              {resultado.esperadas.map((item, idx) => (
                <li key={`${item.vacina}-${item.idade_meses_inicio}-${idx}`} className="card-vacina">
                  <div className="badge-idade">{item.idadeFormatada}</div>
                  <div className="conteudo-vacina">
                    <div className="topo-vacina">
                      <h4>{item.vacina}</h4>
                      <span className="badge-dose">{item.doses}</span>
                    </div>
                    {item.observacaoTexto && <p className="obs-vacina">{item.observacaoTexto}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}

          {mostrarFuturas && resultado.futuras.length > 0 && (
            <div className="bloco-futuras">
              <h3>Próximas doses do calendário</h3>
              <ol className="timeline-vacinas timeline-futura">
                {resultado.futuras.map((item, idx) => (
                  <li
                    key={`futura-${item.vacina}-${item.idade_meses_inicio}-${idx}`}
                    className="card-vacina"
                  >
                    <div className="badge-idade badge-idade-futura">{item.idadeFormatada}</div>
                    <div className="conteudo-vacina">
                      <div className="topo-vacina">
                        <h4>{item.vacina}</h4>
                        <span className="badge-dose">{item.doses}</span>
                      </div>
                      {item.observacaoTexto && <p className="obs-vacina">{item.observacaoTexto}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
