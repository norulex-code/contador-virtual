import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apurarSimples, janela } from '../src/fiscal/simples.js';
import { tabela } from '../src/fiscal/tabelas-simples.js';
import { apurarMei } from '../src/fiscal/mei.js';
import { apurarPresumido } from '../src/fiscal/presumido.js';
import { apurarReal } from '../src/fiscal/real.js';
import { calcularFolha } from '../src/fiscal/folha.js';
import { vencimento } from '../src/fiscal/agenda.js';
import { intervalo, feriados } from '../src/nucleo/datas.js';
import { centavos, reais } from '../src/nucleo/dinheiro.js';
import { cnpjValido } from '../src/nucleo/documento.js';

const hist = (de, ate, interno, folha = null, externo = 0) => Object.fromEntries(intervalo(de, ate).map((m) => [m, { interno, externo, folha }]));
const S = (x) => apurarSimples({ inicio: '2020-01-10', ...x });

test('partilhas dos anexos somam 100% e as faixas são contínuas', () => {
  for (const c of ['2026-11', '2027-03']) for (const [a, faixas] of Object.entries(tabela(c).anexos)) faixas.forEach((f, i) => {
    const s = Object.values(f.partilha).reduce((x, y) => x + y, 0);
    assert.ok(Math.abs(s - 100) < 1e-6, `${c} anexo ${a} faixa ${i + 1}: ${s}`);
    if (i && i < 5) { const r = faixas[i - 1].ate / 100, ef = (g) => r * g.aliquota / 100 - g.deducao / 100; assert.ok(Math.abs(ef(f) - ef(faixas[i - 1])) < 1, `${c} ${a} ${i}`); }
  });
});
test('exemplo publicado: Fator R com ISS retido e comércio (02/2026 = R$ 3.192,85)', () => {
  const h = { ...hist('2025-01', '2025-12', 4000000, 1200000), '2026-01': { interno: 4500000, externo: 0, folha: 1200000 } };
  const r = S({ comp: '2026-02', historico: h, receitas: [{ anexo: 'FATOR_R', valor: 3000000, tratamentos: ['ISS_RETIDO'] }, { anexo: 'I', valor: 1800000 }] });
  assert.equal(r.fatorR.valor, 0.29); assert.equal(r.fatorR.anexo, 'III');
  assert.equal(r.linhas[0].total, 199723); assert.equal(r.linhas[1].total, 119562); assert.equal(r.total, 319285);
});
test('Fator R abaixo de 28% leva ao Anexo V; folha ausente bloqueia', () => {
  const b = { comp: '2026-11', receitas: [{ anexo: 'FATOR_R', valor: 1000000 }] };
  const r = S({ ...b, historico: hist('2025-01', '2026-10', 1000000, 200000) });
  assert.equal(r.fatorR.anexo, 'V'); assert.ok(Math.abs(r.total - 155000) <= 3); // cada tributo é arredondado à parte
  assert.throws(() => S({ ...b, historico: hist('2025-01', '2026-10', 1000000) }), { codigo: 'FOLHA_INCOMPLETA' });
});
test('histórico incompleto lista os meses que faltam', () => {
  assert.throws(() => S({ comp: '2026-11', historico: hist('2026-01', '2026-10', 1), receitas: [{ anexo: 'I', valor: 1 }] }), (e) => e.codigo === 'HISTORICO_INCOMPLETO' && e.faltam.join() === '2025-11,2025-12');
});
test('início de atividade: 1º mês usa a receita × 12; depois a média', () => {
  const a = apurarSimples({ comp: '2026-05', inicio: '2026-05-02', historico: {}, receitas: [{ anexo: 'I', valor: 2000000 }] });
  assert.equal(a.rbt12.interno, 24000000);
  const b = apurarSimples({ comp: '2026-07', inicio: '2026-05-02', historico: hist('2026-05', '2026-06', 1000000), receitas: [{ anexo: 'I', valor: 1000000 }] });
  assert.equal(b.rbt12.interno, 12000000); assert.equal(b.total, 40000);
});
test('2027: janela muda, CBS e IBS entram, opção pelo regime regular os retira', () => {
  assert.deepEqual([janela('2027-03', '2020-01-01')[0], janela('2027-03', '2020-01-01').at(-1)], ['2026-02', '2027-01']);
  const base = { comp: '2027-03', historico: hist('2026-01', '2027-02', 1500000), receitas: [{ anexo: 'I', valor: 1500000 }] };
  const d = S(base), f = S({ ...base, ibsCbsFora: true });
  assert.equal(d.total, 60000); assert.equal(d.tributos.CBS, 9198); assert.equal(d.tributos.IBS, 102); assert.equal(d.tributos.PIS, undefined);
  assert.equal(f.total, 60000 - 9198 - 102);
});
test('exportação e ICMS-ST retiram os tributos certos', () => {
  const h = hist('2025-01', '2026-10', 1000000);
  assert.equal(S({ comp: '2026-11', historico: h, receitas: [{ anexo: 'I', valor: 1000000, tratamentos: ['ICMS_ST'] }] }).tributos.ICMS, 0);
  const e = S({ comp: '2026-11', historico: hist('2025-01', '2026-10', 0, null, 1000000), receitas: [{ anexo: 'I', valor: 1000000, mercado: 'externo' }] });
  assert.equal(e.total, e.tributos.IRPJ + e.tributos.CSLL + e.tributos.CPP);
});
test('teto de 5% do ISS na 5ª faixa do Anexo III mantém o total', () => {
  const r = S({ comp: '2026-01', historico: hist('2025-01', '2025-12', 28000000), receitas: [{ anexo: 'III', valor: 10000000 }] });
  assert.ok(r.linhas[0].tetoIss); assert.equal(r.tributos.ISS, 500000);
  assert.ok(Math.abs(r.total - Math.round(10000000 * r.linhas[0].efetiva / 100)) <= 60, String(r.total)); // redistribuição legal soma 99,98~100%
});
test('sublimite e limite param a automação', () => {
  assert.throws(() => S({ comp: '2026-12', historico: { ...hist('2025-01', '2025-12', 20000000), ...hist('2026-01', '2026-11', 32000000) }, receitas: [{ anexo: 'I', valor: 32000000 }] }), { codigo: 'SUBLIMITE' });
  const fora = S({ comp: '2026-12', historico: hist('2025-01', '2026-11', 32000000), receitas: [{ anexo: 'I', valor: 32000000 }] });
  assert.equal(fora.tributos.ICMS, 0); // ano anterior acima do sublimite: ICMS e ISS fora do DAS
  assert.throws(() => S({ comp: '2026-02', historico: hist('2025-01', '2026-01', 45000000), receitas: [{ anexo: 'I', valor: 1 }] }), { codigo: 'EXCLUIDA' });
});
test('MEI 2026 e 2027', () => {
  assert.equal(apurarMei({ comp: '2026-11', atividade: 'SERVICO' }).total, 8605);
  assert.equal(apurarMei({ comp: '2026-11', atividade: 'COMERCIO' }).total, 8205);
  const n = apurarMei({ comp: '2027-01', atividade: 'SERVICO' }); assert.equal(n.total, 8715 + 500 + 100); assert.ok(n.avisos.length);
});
test('Presumido: PIS/Cofins mensal e IRPJ/CSLL no fim do trimestre', () => {
  const m = { receitas: { SERVICOS: 10000000 } };
  const o = apurarPresumido({ comp: '2026-11', meses: { '2026-11': m } });
  assert.deepEqual([o.tributos.PIS, o.tributos.COFINS, o.trimestral], [65000, 300000, null]);
  const d = apurarPresumido({ comp: '2026-12', meses: { '2026-10': m, '2026-11': m, '2026-12': m } });
  assert.equal(d.trimestral.baseIrpj, 9600000); assert.equal(d.trimestral.irpjTotal, 1440000 + 360000); assert.equal(d.trimestral.csll, 864000);
});
test('Presumido: acréscimo da LC 224 só sobre o excedente; CSLL a partir de 04/2026', () => {
  const m = { receitas: { SERVICOS: 50000000 } };
  const t2 = apurarPresumido({ comp: '2026-06', meses: { '2026-04': m, '2026-05': m, '2026-06': m } }).trimestral;
  assert.equal(t2.excedente, 25000000); assert.equal(t2.acrescimoIrpj, 800000); assert.equal(t2.acrescimoCsll, 800000);
  const t1 = apurarPresumido({ comp: '2026-03', meses: { '2026-01': m, '2026-02': m, '2026-03': m } }).trimestral;
  assert.equal(t1.acrescimoCsll, 0); assert.equal(t1.acrescimoIrpj, 800000);
});
test('Presumido em 2027 usa CBS 10,4% e IBS 0,1%', () => {
  const r = apurarPresumido({ comp: '2027-01', meses: { '2027-01': { receitas: { COMERCIO: 10000000 } } } });
  assert.deepEqual([r.tributos.CBS, r.tributos.IBS, r.tributos.PIS], [1040000, 10000, undefined]);
});
test('Lucro Real: créditos, trava de 30% e prejuízo', () => {
  const m = { receita: 50000000, custos: 20000000, despesas: 10000000, creditos: 20000000 };
  const r = apurarReal({ comp: '2026-06', meses: { '2026-04': m, '2026-05': m, '2026-06': m }, prejuizo: 100000000, baseNegativa: 100000000 });
  assert.equal(r.tributos.PIS, 825000 - 330000); assert.equal(r.trimestral.ajustado, 60000000); assert.equal(r.trimestral.compensadoIrpj, 18000000);
  assert.equal(r.trimestral.irpjTotal, 6300000 + 3600000); assert.equal(r.trimestral.prejuizoFinal, 82000000);
  const p = apurarReal({ comp: '2026-06', meses: { '2026-06': { receita: 100, despesas: 500 } } });
  assert.equal(p.trimestral.irpjTotal, 0); assert.equal(p.trimestral.prejuizoFinal, 400);
});
test('folha 2026: INSS progressivo, isenção até R$ 5 mil e pró-labore', () => {
  const f = calcularFolha({ comp: '2026-11', pessoas: [{ tipo: 'EMPREGADO', salario: 847555 }, { tipo: 'EMPREGADO', salario: 500000 }, { tipo: 'PROLABORE', salario: 162100 }], patronalFora: true });
  assert.equal(f.linhas[0].inss, 98809); assert.equal(f.linhas[1].irrf, 0); assert.ok(f.linhas[0].irrf > 0);
  assert.equal(f.linhas[2].inss, 17831); assert.equal(f.linhas[2].fgts, 0); assert.ok(f.patronal > 0);
});
test('vencimentos: DAS posterga, demais antecipam', () => {
  assert.equal(vencimento('DAS', '2026-11'), '2026-12-21'); assert.equal(vencimento('DCTFWEB', '2026-11'), '2026-12-18');
  assert.equal(vencimento('PIS', '2026-11'), '2026-12-24'); assert.equal(vencimento('IRPJ', '2026-12'), '2027-01-29');
  assert.ok(feriados(2026).has('2026-04-03') && feriados(2026).has('2026-02-17') && feriados(2026).has('2026-06-04'));
});
test('dinheiro e CNPJ (numérico e alfanumérico)', () => {
  assert.equal(centavos('1.234,56'), 123456); assert.equal(centavos('1234.5'), 123450); assert.equal(centavos(0.29), 29); assert.throws(() => centavos('abc')); assert.equal(reais(123456), 'R$ 1.234,56');
  assert.ok(cnpjValido('11.222.333/0001-81') && cnpjValido('12.ABC.345/01DE-35') && !cnpjValido('11.222.333/0001-82') && !cnpjValido('11111111111111'));
});
