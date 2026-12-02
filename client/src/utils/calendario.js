/**
 * Funções puras executadas exclusivamente no navegador para calcular
 * idade em meses completos e filtrar vacinas esperadas até hoje.
 */

export function calcularIdadeEmMeses(dataNascimentoStr, referencia = new Date()) {
  if (!dataNascimentoStr || typeof dataNascimentoStr !== 'string') {
    return null;
  }

  const partes = dataNascimentoStr.split('-').map(Number);
  if (partes.length !== 3 || partes.some(Number.isNaN)) {
    return null;
  }

  const [anoNasc, mesNasc, diaNasc] = partes;
  const nasc = new Date(anoNasc, mesNasc - 1, diaNasc);
  if (
    nasc.getFullYear() !== anoNasc ||
    nasc.getMonth() !== mesNasc - 1 ||
    nasc.getDate() !== diaNasc
  ) {
    return null;
  }

  const refAno = referencia.getFullYear();
  const refMes = referencia.getMonth() + 1;
  const refDia = referencia.getDate();

  if (
    anoNasc > refAno ||
    (anoNasc === refAno && mesNasc > refMes) ||
    (anoNasc === refAno && mesNasc === refMes && diaNasc > refDia)
  ) {
    return null;
  }

  let meses = (refAno - anoNasc) * 12 + (refMes - mesNasc);
  if (refDia < diaNasc) {
    meses -= 1;
  }
  return Math.max(0, meses);
}

export function formatarIdadeMeses(meses) {
  const valor = Number(meses);
  if (Number.isNaN(valor) || valor < 0) return '';
  if (valor === 0) return 'Ao nascer';
  if (valor < 12) return valor === 1 ? '1 mês' : `${valor} meses`;

  const anos = Math.floor(valor / 12);
  const restoMeses = valor % 12;
  const textoAnos = anos === 1 ? '1 ano' : `${anos} anos`;
  if (restoMeses === 0) return textoAnos;
  const textoMeses = restoMeses === 1 ? '1 mês' : `${restoMeses} meses`;
  return `${textoAnos} e ${textoMeses}`;
}

export function filtrarVacinasEsperadas(calendario, dataNascimentoStr, referencia = new Date()) {
  const idadeMeses = calcularIdadeEmMeses(dataNascimentoStr, referencia);
  if (idadeMeses === null) {
    return { idadeMeses: null, esperadas: [], futuras: [] };
  }

  const ordenado = [...(calendario || [])].sort(
    (a, b) => Number(a.idade_meses_inicio ?? 0) - Number(b.idade_meses_inicio ?? 0)
  );

  const esperadas = [];
  const futuras = [];

  for (const item of ordenado) {
    const inicio = Number(item.idade_meses_inicio ?? 0);
    const normalizado = {
      ...item,
      observacaoTexto: item['observação'] ?? item.observacao ?? '',
      idadeFormatada: formatarIdadeMeses(inicio),
    };
    if (inicio <= idadeMeses) {
      esperadas.push(normalizado);
    } else {
      futuras.push(normalizado);
    }
  }

  return { idadeMeses, esperadas, futuras };
}
