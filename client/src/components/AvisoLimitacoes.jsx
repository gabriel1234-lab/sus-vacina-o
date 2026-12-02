import React from 'react';

export function AvisoLimitacoes({ texto }) {
  const mensagem =
    texto ||
    'A cobertura vacinal calculada tem limitações: pode sofrer impacto de sub-registro ou atraso de digitação nos sistemas oficiais, além de utilizar população estimada/censitária do IBGE.';

  return (
    <div className="aviso-limitacoes" role="note" aria-label="Aviso sobre limitações dos dados">
      <span className="aviso-icone" aria-hidden="true">
        !
      </span>
      <div>
        <strong>Limitações da cobertura calculada:</strong> {mensagem}
      </div>
    </div>
  );
}
