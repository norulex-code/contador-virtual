import { randomBytes } from 'node:crypto';
import { abrirBanco } from '../../src/banco.js';
import { criarCofre } from '../../src/integracoes/cofre.js';
import { receitaSimulada } from '../../src/integracoes/fabrica-simulada.js';
import { criarMotor } from '../../src/automacao/motor.js';
import { comDigitos } from '../../src/nucleo/documento.js';
import { fixarRelogio, somarMeses, intervalo } from '../../src/nucleo/datas.js';
export const CNPJ = (n) => comDigitos(String(n).padStart(8, '1') + '0001');
export const CADASTRO = { razao: 'EMPRESA TESTE LTDA', uf: 'SP', municipio: 'SAO PAULO', cod_ibge: '3550308', cod_tom: '7107', inicio_atividade: '2020-01-10', cnae: '4781400', cnae_descricao: 'Vestuário', cnaes: [], situacao_cadastral: 'ATIVA', email: 'antigo@contador.com', simples: true, mei: false };
export function ambiente({ hoje = '2026-11-10', cadastro = {}, ...o } = {}) {
  fixarRelogio(hoje);
  const db = abrirBanco(), cofre = criarCofre(randomBytes(32).toString('base64')), receita = o.receita || receitaSimulada(db);
  const motor = criarMotor({ db, receita, cofre, consultarCnpj: async () => ({ ...CADASTRO, ...cadastro }), escritorio: 'Escritório Teste', ...o });
  const x = { db, cofre, rec: receita, motor, api: receita.api,
    exc: (id) => db.todos('SELECT * FROM excecoes WHERE cliente_id = ? AND resolvida_em IS NULL ORDER BY codigo', id).map((e) => e.codigo),
    ap: (id, c) => db.um('SELECT * FROM apuracoes WHERE cliente_id = ? AND comp = ?', id, c), guias: (id) => db.todos('SELECT * FROM guias WHERE cliente_id = ? ORDER BY id', id),
    envios: () => db.todos('SELECT * FROM envios ORDER BY id'),
    historico(id, comp, valor, folha = 0) { for (const m of intervalo(somarMeses(comp, -24), somarMeses(comp, -1))) db.rodar('INSERT OR IGNORE INTO competencias (cliente_id, comp, interno, externo, folha, confirmada) VALUES (?,?,?,0,?,1)', id, m, valor, folha); },
    receita(id, comp, valor, chave = `t${comp}${Math.random()}`) { motor.gravarDocumento(motor.dados.cliente(id), { tipo: 'INFORMADA', chave, comp, valor }, 'teste'); motor.confirmar(motor.dados.cliente(id), comp, 'cliente'); },
    ok: (id) => db.rodar('UPDATE clientes SET classificacao_ok = 1 WHERE id = ?', id) };
  return x;
}
