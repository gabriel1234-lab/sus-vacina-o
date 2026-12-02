import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcularIdadeEmMeses,
  filtrarVacinasEsperadas,
  formatarIdadeMeses,
} from './calendario.js';

test('calcularIdadeEmMeses calcula meses completos corretamente', () => {
  const ref = new Date(2026, 11, 1); // 2026-12-01
  assert.equal(calcularIdadeEmMeses('2026-12-01', ref), 0);
  assert.equal(calcularIdadeEmMeses('2025-12-01', ref), 12);
  assert.equal(calcularIdadeEmMeses('2025-10-15', ref), 13);
  assert.equal(calcularIdadeEmMeses('2026-12-02', ref), null);
  assert.equal(calcularIdadeEmMeses('invalida', ref), null);
});

test('filtrarVacinasEsperadas ordena e separa esperadas ate hoje de futuras', () => {
  const calendario = [
    { vacina: 'Tríplice Viral', idade_meses_inicio: 12, doses: '1ª dose', 'observação': 'Aos 12 meses' },
    { vacina: 'BCG', idade_meses_inicio: 0, doses: 'Dose única', 'observação': 'Ao nascer' },
    { vacina: 'Pentavalente', idade_meses_inicio: 2, doses: '1ª dose', 'observação': 'Aos 2 meses' },
  ];
  const ref = new Date(2026, 11, 1);
  const { idadeMeses, esperadas, futuras } = filtrarVacinasEsperadas(calendario, '2026-09-01', ref);

  assert.equal(idadeMeses, 3);
  assert.deepEqual(
    esperadas.map((v) => v.vacina),
    ['BCG', 'Pentavalente']
  );
  assert.deepEqual(
    futuras.map((v) => v.vacina),
    ['Tríplice Viral']
  );
});

test('formatarIdadeMeses formata corretamente em português', () => {
  assert.equal(formatarIdadeMeses(0), 'Ao nascer');
  assert.equal(formatarIdadeMeses(1), '1 mês');
  assert.equal(formatarIdadeMeses(6), '6 meses');
  assert.equal(formatarIdadeMeses(12), '1 ano');
  assert.equal(formatarIdadeMeses(15), '1 ano e 3 meses');
});
