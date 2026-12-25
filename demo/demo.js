// Demonstração local com empresas fictícias. Banco em memória, só em 127.0.0.1, sempre simulada: não lê o .env, não abre o
// banco real e não toca no login do sistema. A sessão de demonstração é criada apenas dentro deste banco descartável.
import { randomBytes } from 'node:crypto';
import { abrirBanco } from '../src/banco.js';
import { montar } from '../src/servidor.js';
import { comDigitos } from '../src/nucleo/documento.js';
import { fixarRelogio, intervalo, somarMeses } from '../src/nucleo/datas.js';

if (process.env.AMBIENTE === 'producao') { console.error('A demonstração não roda em produção.'); process.exit(1); }
const porta = Number(process.env.PORTA_DEMO || 8099), origem = `http://localhost:${porta}`, db = abrirBanco(':memory:');
fixarRelogio('2026-10-08');
const E = [ // [razão, cnae, simples, mei, regime, receita média, folha, presunção]
  ['PADARIA PÃO DA SERRA LTDA', '1091102', 1, 0, null, 62_000_00, 14_000_00], ['CLÍNICA FISIOVIDA LTDA', '8650004', 1, 0, null, 48_000_00, 15_500_00], ['NORTE CÓDIGO SOFTWARE LTDA', '6201501', 1, 0, null, 71_000_00, 9_000_00], ['JOANA PRADO DESIGN', '7410202', 1, 1, null, 0, 0],
  ['ATLAS ENGENHARIA E PROJETOS LTDA', '7112000', 0, 0, 'PRESUMIDO', 185_000_00, 32_000_00], ['DISTRIBUIDORA MARÉ ALTA S.A.', '4639701', 0, 0, 'REAL', 1_900_000_00, 140_000_00], ['LIMPA BEM SERVIÇOS LTDA', '8121400', 1, 0, null, 90_000_00, 38_000_00], ['MERCEARIA DOIS IRMÃOS LTDA', '4712100', 1, 0, null, 34_000_00, 4_200_00]];
const cad = new Map(E.map((e, i) => [comDigitos(String(10203040 + i * 1111111) + '0001'), e]));
const app = montar({ ambiente: 'simulado', chaveMestra: randomBytes(32).toString('base64'), origem, clientId: 'demo.apps.googleusercontent.com', admin: 'contador@demo.test', escritorio: 'Escritório Demonstração', painelHash: process.env.PAINEL_TOKEN_SHA256 || '', banco: ':memory:' }, { db,
  consultar: async (c) => { const e = cad.get(c) || ['EMPRESA FICTÍCIA ' + c.slice(0, 4) + ' LTDA', '4781400', 1, 0]; return { razao: e[0], uf: 'MG', municipio: 'BELO HORIZONTE', cod_ibge: '3106200', cod_tom: '4123', inicio_atividade: '2019-03-01', cnae: e[1], cnae_descricao: 'Atividade fictícia', cnaes: [], situacao_cadastral: 'ATIVA', simples: !!e[2], mei: !!e[3], endereco: { municipio: '3106200', cep: '30130010', logradouro: 'AVENIDA FICTICIA', numero: '100', complemento: '', bairro: 'CENTRO' } }; } });
const { motor } = app, ids = [], doc = (id, comp, v) => { motor.gravarDocumento(motor.dados.cliente(id), { tipo: 'INFORMADA', chave: 'demo:' + comp, comp, valor: v, descricao: 'Receita fictícia' }, 'demo'); motor.confirmar(motor.dados.cliente(id), comp, 'cliente'); };
for (const [cnpj, e] of cad) {
  const id = await motor.cadastrar({ cnpj, email: `financeiro${ids.length + 1}@empresa.test`, regime: e[4] }, 'demo'); ids.push(id);
  for (const m of intervalo('2025-06', '2026-08')) db.rodar('INSERT INTO competencias (cliente_id, comp, interno, externo, folha, confirmada) VALUES (?,?,?,0,?,1)', id, m, Math.round(e[5] * (0.9 + ((Number(m.slice(5)) * 7) % 10) / 50)), e[6]);
  if (id !== 8) db.rodar('UPDATE clientes SET classificacao_ok = 1 WHERE id = ?', id); if (e[4]) db.rodar("UPDATE clientes SET config = json_set(config, '$.issAliquota', 3) WHERE id = ?", id);
}
db.rodar("INSERT INTO pessoas (cliente_id, nome, tipo, salario, desde) VALUES (3, 'Sócia fictícia', 'PROLABORE', 900000, '2026-09')");
db.rodar("INSERT INTO lancamentos (cliente_id, comp, tipo, valor, descricao, criado_em) SELECT 6, '2026-' || m, t, v, 'Fictício', '2026' FROM (SELECT '07' m UNION SELECT '08' UNION SELECT '09' UNION SELECT '10' UNION SELECT '11'), (SELECT 'CUSTO' t, 131000000 v UNION SELECT 'DESPESA', 41000000 UNION SELECT 'CREDITO', 125000000)");
for (const [dia, comp] of [['2026-10-08', '2026-09'], ['2026-11-09', '2026-10'], ['2026-12-08', '2026-11']]) {
  fixarRelogio(dia); const ultimo = comp === '2026-11';
  ids.forEach((id, i) => { db.rodar('INSERT INTO competencias (cliente_id, comp, folha) VALUES (?,?,?) ON CONFLICT (cliente_id, comp) DO UPDATE SET folha = excluded.folha', id, comp, E[i][6]); if (E[i][3] || (ultimo && [0, 7].includes(i)) || i === 7) return; doc(id, comp, Math.round(E[i][5] * (ultimo && i === 1 ? 3.6 : 1 + (i % 3) / 40))); });
  await motor.ciclo();
  if (!ultimo) { for (const x of db.todos("SELECT * FROM apuracoes WHERE estado = 'revisao'")) motor.aprovar(x.cliente_id, x.comp, x.total_oficial ?? x.total, 'contador@demo.test'); await motor.ciclo(); for (const g of db.todos("SELECT g.*, c.cnpj FROM guias g JOIN clientes c ON c.id = g.cliente_id WHERE g.comp = ? AND g.estado = 'enviada'", comp)) { if (g.tipo === 'DAS') app.receita.api.marcarPaga(g.cnpj, comp); motor.pagar(g.id, 'demo'); } }
}
const nota = (id, n, o) => motor.notas.emitir(motor.dados.cliente(id), { pedido: `demonstracao-${id}-${n}`, data: '2026-12-03', servico: '230101', descricao: 'Identidade visual e cartão de visita', valor: 1_800_00, ...o }, 'cliente@demo.test'), T = (n, nome) => ({ doc: comDigitos(String(55443300 + n) + '0001'), nome });
await nota(4, 1, { tomador: T(1, 'CAFÉ DA PRAÇA LTDA') }); const cn = await nota(4, 2, { tomador: T(2, 'STUDIO AURORA LTDA'), valor: 950_00, descricao: 'Material para redes sociais' }); await nota(4, 3, { tomador: T(2, 'STUDIO AURORA LTDA'), valor: 590_00, descricao: 'Material para redes sociais' }); await motor.notas.cancelar(motor.dados.cliente(4), motor.notas.nota(cn.id), { motivo: 1, texto: 'Valor digitado errado, nota refeita' }, 'cliente@demo.test');
{ const c = motor.dados.cliente(2), t = [['11222333000181', 'PREFEITURA FICTÍCIA DE SERRA AZUL', 4200_00], ['11444777000161', 'PLANO DE SAÚDE EXEMPLO S/A', 9800_00], [null, 'MARIA FICTÍCIA', 350_00]]; let n = 100; // notas antigas, para o resumo por cliente
  for (let i = 1; i <= 6; i++) { const comp = `2026-0${i}`; if (comp < c.desde) for (const [doc, nome, v] of t) if (doc || i % 2) motor.gravarAnterior(c, { chave: `demo:${n}`, comp, numero: String(n++), data: comp + '-05', tomador: nome, tomador_doc: doc, descricao: 'Atendimentos do mês', valor: v + i * 100_00 }); } }
db.rodar("UPDATE clientes SET config = json_set(config, '$.autonomo', json('true')) WHERE id IN (2, 4)"); await motor.ciclo(); // empresas em que o dono confere e autoriza
if (process.env.DEMO_UNICA) { // uma empresa só: um escritório de advocacia fictício
  db.rodar('UPDATE clientes SET ativo = 0'); const id = await motor.cadastrar({ cnpj: comDigitos('991234560001') }, 'demo'); db.rodar("UPDATE clientes SET razao = 'ADVOCACIA EXEMPLO', cnae = '6911701', desde = '2026-11', config = json_set(config, '$.anexo', 'IV', '$.tratamentos', json('[]')) WHERE id = ?", id);
  db.rodar("INSERT INTO pessoas (cliente_id, nome, tipo, salario, desde) VALUES (?, 'Sócia fictícia', 'PROLABORE', 300000, '2026-11')", id);
  for (const [n, nome, valor, x] of [[11, 'INTERNET EXEMPLO LTDA', 3000_00], [12, 'POSTO FICTÍCIO LTDA', 2400_00, { dia: 10, descricao: 'Honorários advocatícios {mes}/{ano}. Vencimento em {vencimento}' }], [13, 'COOPERATIVA DE EXEMPLO', 1500_00, { issRetido: true, aliquota: 5 }]]) motor.mensais.salvar(motor.dados.cliente(id), { valor, servico: '171401', descricao: 'Honorários advocatícios {mes}/{ano}', tomador: { ...T(n, nome), endereco: { municipio: '3106200', cep: '30130010', logradouro: 'RUA FICTÍCIA', numero: '10', bairro: 'CENTRO' } }, ...x }, 'demo');
  await motor.cicloCliente(id);
}
app.contas.criar({ email: 'cliente@demo.test', papel: 'cliente' }, 'demo'); db.rodar('INSERT INTO acessos_portal SELECT u.id, c.id FROM usuarios u, clientes c WHERE u.papel = ? AND c.id IN (1, 2, 4)', 'cliente');
const entrar = (email, sub) => { const id = app.contas.resolver({ sub, email, emailVerificado: true, nome: 'Demonstração' }); return app.contas.abrirSessao(id, sub); };
const sessoes = { equipe: entrar('contador@demo.test', 'demo-1'), cliente: entrar('cliente@demo.test', 'demo-2'), novo: (app.contas.criar({ email: 'novo@demo.test', papel: 'cliente' }, 'demo'), entrar('novo@demo.test', 'demo-3')) };
const normal = app.servidor.listeners('request')[0]; app.servidor.removeAllListeners('request');
app.servidor.on('request', (q, r) => { const m = /^\/demo\/(equipe|cliente|novo)$/.exec(q.url); if (!m) return normal(q, r); r.writeHead(303, { location: '/', 'set-cookie': `__Host-cv_sessao=${sessoes[m[1]]}; Path=/; Secure; HttpOnly; SameSite=Lax` }); r.end(); });
app.servidor.listen(porta, '127.0.0.1', () => console.log(`Demonstração pronta (dados fictícios, data fixada em 08/12/2026):\n  Escritório: ${origem}/demo/equipe\n  Cliente:    ${origem}/demo/cliente\n  Dono novo:  ${origem}/demo/novo`));
