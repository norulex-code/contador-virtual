// Uma empresa só: telas diretas para a equipe, e agenda que não promete o que não foi feito.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ambiente, CNPJ } from './apoio/ambiente.js';
import { criarApi } from '../src/api.js';
import { criarContas } from '../src/auth/contas.js';

test('empresa única e agenda', async () => {
  const x = ambiente({ hoje: '2026-12-25', cadastro: { cnae: '6911701' } }), contas = criarContas(x.db); let t = Promise.resolve();
  const api = criarApi({ db: x.db, motor: x.motor, contas, receita: x.rec, status: () => ({}), consultar: async () => ({}), emSegundoPlano: (p) => { t = p; } });
  const eq = { id: 1, email: 'a@x.com', papel: 'admin' }, dono = { id: 2, email: 'd@x.com', papel: 'cliente' }, ir = async (u, metodo, c, corpo, consulta = {}) => { const r = await api.tratar({ metodo, caminho: '/api' + c, usuario: u, corpo, consulta }); await t; return r; };
  assert.equal((await ir(eq, 'GET', '/eu')).unica, null);
  const id = await x.motor.cadastrar({ cnpj: CNPJ(1) }, 't'); x.db.rodar("UPDATE clientes SET desde = '2026-11' WHERE id = ?", id);
  assert.equal((await ir(eq, 'GET', '/eu')).unica.id, id); assert.equal((await ir(dono, 'GET', '/eu')).unica, null);
  const b = await x.motor.cadastrar({ cnpj: CNPJ(2) }, 't'); assert.equal((await ir(eq, 'GET', '/eu')).unica, null);
  await ir(eq, 'PATCH', `/clientes/${b}`, { ativo: false }); assert.equal((await ir(eq, 'GET', '/eu')).unica.id, id);
  const ag = (mes) => ir(eq, 'GET', '/agenda', undefined, { mes });
  let l = await ag('2026-12'); assert.equal(l.length, 1); assert.equal(l[0].feito, false); assert.equal((await ag('2026-11'))[0].feito, null);
  // só pró-labore: eSocial e INSS, sem FGTS; a guia de INSS só conta como feita quando existe
  await ir(eq, 'POST', `/clientes/${id}/pessoas`, { nome: 'Sócia', tipo: 'PROLABORE', salario: 3000_00, desde: '2026-11' });
  l = await ag('2026-12'); assert.equal(l.length, 3); assert.ok(!l.some((o) => /FGTS/.test(o.nome))); assert.equal(l.find((o) => /INSS/.test(o.nome)).feito, x.guias(id).some((g) => g.tipo === 'INSS')); x.db.rodar("DELETE FROM guias WHERE tipo = 'INSS'"); assert.equal((await ag('2026-12')).find((o) => /INSS/.test(o.nome)).feito, false);
  x.historico(id, '2026-11', 20_000_00); x.receita(id, '2026-11', 20_000_00); await x.motor.cicloCliente(id); const a = x.ap(id, '2026-11'); x.motor.aprovar(id, '2026-11', a.total_oficial ?? a.total, 't'); await x.motor.cicloCliente(id);
  l = await ag('2026-12'); assert.equal(l.find((o) => /Simples/.test(o.nome)).feito, true); assert.equal(l.find((o) => /INSS/.test(o.nome)).feito, x.guias(id).some((g) => g.tipo === 'INSS'));
  await ir(eq, 'POST', `/clientes/${id}/pessoas`, { nome: 'Empregada', tipo: 'EMPREGADO', salario: 2000_00, desde: '2026-11' }); assert.ok((await ag('2026-12')).some((o) => /FGTS/.test(o.nome)));
});
