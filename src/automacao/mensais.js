// Notas mensais: quem paga todo mês o mesmo valor. A plataforma prepara a lista; uma pessoa confere e autoriza a emissão.
import { agoraISO, hoje, compBR, somarMeses, ultimoDia, br } from '../nucleo/datas.js';
import { exigir } from '../nucleo/erro.js';
import { reais } from '../nucleo/dinheiro.js';
import { emailMensais } from './mensagens.js';

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'], MARCAS = ['mes', 'ano', 'vencimento'];
/** Troca {mes}, {ano} e {vencimento}: o mês e o ano nunca são digitados. */
export function preencher(modelo, comp, dia = null) {
  const venc = dia ? br(`${comp}-${String(Math.min(dia, Number(ultimoDia(comp).slice(8)))).padStart(2, '0')}`) : '';
  return modelo.replace(/\{(mes|ano|vencimento)\}/g, (_, k) => ({ mes: MESES[Number(comp.slice(5)) - 1], ano: comp.slice(0, 4), vencimento: venc })[k]);
}

export function criarMensais({ db, motor }) {
  const ler = (r) => r && { ...r, dados: JSON.parse(r.dados) }, prefixo = (id, comp) => `mensal-${String(id).padStart(6, '0')}-${comp}-`;
  const vale = (r, comp) => r.desde <= comp && (!r.ate || r.ate >= comp);
  const um = (c, id) => { const r = ler(db.um('SELECT * FROM notas_mensais WHERE id = ? AND cliente_id = ?', Number(id), c.id)); exigir(r, 'Cliente mensal não encontrado', 404); return r; };

  function validar(c, b) {
    exigir(typeof b.descricao === 'string' && b.descricao.length <= 1000, 'Descrição inválida'); const soltas = [...b.descricao.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((m) => !MARCAS.includes(m)); exigir(!soltas.length, `Não reconheço {${soltas[0]}} na descrição. Use {mes}, {ano} ou {vencimento}.`);
    const dia = b.dia === null || b.dia === undefined || b.dia === '' ? null : Number(b.dia); exigir(dia === null || (Number.isInteger(dia) && dia >= 1 && dia <= 31), 'Dia de vencimento inválido'); exigir(dia || !b.descricao.includes('{vencimento}'), 'Informe o dia do vencimento para usar {vencimento}');
    exigir(b.tomador, 'Informe o cliente'); const { data: _, ...d } = motor.notas.conferirCorpo(c, { ...b, descricao: b.descricao }); return { d, dia };
  }
  function salvar(c, b, quem, id = null) {
    const antes = id && um(c, id), { d, dia } = validar(c, antes ? { ...antes.dados, dia: antes.dia, ...b, tomador: { ...antes.dados.tomador, ...(b.email !== undefined && { email: b.email || null }) } } : b);
    return db.tx(() => {
      if (antes) db.rodar('UPDATE notas_mensais SET valor = ?, dia = ?, dados = ? WHERE id = ?', d.valor, dia, JSON.stringify(d), antes.id);
      else { exigir(!db.todos('SELECT * FROM notas_mensais WHERE cliente_id = ? AND ate IS NULL AND doc = ?', c.id, d.tomador.doc).some((r) => JSON.parse(r.dados).descricao === d.descricao), 'Este cliente já está na lista mensal com a mesma descrição', 409); id = Number(db.rodar('INSERT INTO notas_mensais (cliente_id, doc, valor, dia, dados, desde, criado_em) VALUES (?,?,?,?,?,?,?)', c.id, d.tomador.doc, d.valor, dia, JSON.stringify(d), hoje().slice(0, 7) < c.desde ? c.desde : hoje().slice(0, 7), agoraISO()).lastInsertRowid); }
      db.auditar(quem, antes ? 'alterar_mensal' : 'incluir_mensal', c.id, { mensal: id, cliente: d.tomador.nome, valor: d.valor, ...(antes && { antes: antes.valor }) }); return { id };
    });
  }
  /** Deixa de emitir a partir do mês atual, sem apagar o que já saiu. */
  function encerrar(c, id, quem) { const r = um(c, id); db.tx(() => { db.rodar('UPDATE notas_mensais SET ate = ? WHERE id = ?', somarMeses(hoje().slice(0, 7), -1), r.id); db.auditar(quem, 'encerrar_mensal', c.id, { mensal: r.id, cliente: r.dados.tomador.nome }); }); avisar(c); return { ok: true }; }

  function situacao(c, r, comp) {
    const l = db.todos("SELECT id, estado, numero_nfse, erro FROM notas WHERE cliente_id = ? AND pedido LIKE ? || '%' ORDER BY id DESC", c.id, prefixo(r.id, comp)), viva = l.find((n) => !['recusada', 'cancelada'].includes(n.estado)), base = { tentativa: l.length + 1 };
    if (viva) return { ...base, estado: viva.estado === 'emitida' ? 'emitida' : 'confirmando', nota: viva.id, numero: viva.numero_nfse };
    // nota do mesmo cliente no mês, importada ou emitida à mão: provavelmente é esta
    const outra = db.um("SELECT numero, valor FROM documentos d WHERE cliente_id = ? AND comp = ? AND tomador_doc = ? AND cancelado = 0 AND tipo <> 'INFORMADA' AND NOT EXISTS (SELECT 1 FROM notas n WHERE n.cliente_id = d.cliente_id AND n.chave = d.chave AND n.pedido LIKE 'mensal-%') ORDER BY valor = ? DESC LIMIT 1", c.id, comp, r.doc, r.valor);
    if (outra) return { ...base, estado: 'existe', numero: outra.numero, valorNota: outra.valor };
    const espera = db.um("SELECT id FROM notas WHERE cliente_id = ? AND comp = ? AND estado IN ('enviando','incerta') AND json_extract(dados, '$.tomador.doc') = ?", c.id, comp, r.doc); if (espera) return { ...base, estado: 'confirmando', nota: espera.id };
    return { ...base, estado: l[0]?.estado || 'pendente', erro: l[0]?.estado === 'recusada' ? l[0].erro : undefined };
  }
  const doMes = (c, comp) => db.todos('SELECT * FROM notas_mensais WHERE cliente_id = ? ORDER BY id', c.id).map(ler).filter((r) => vale(r, comp));
  const dataDe = (comp) => (comp === hoje().slice(0, 7) ? hoje() : ultimoDia(comp));
  function listar(c, comp) {
    const atual = hoje().slice(0, 7); exigir(comp <= atual, 'Escolha um mês que já começou'); exigir(comp >= c.desde, `Escolha um mês a partir de ${compBR(c.desde)}`);
    let bloqueio = motor.notas.impedimento(c); if (!bloqueio) try { motor.notas.conferirData(c, dataDe(comp)); } catch (e) { bloqueio = e.message; }
    return { comp, bloqueio, data: dataDe(comp), itens: doMes(c, comp).map((r) => ({ id: r.id, nome: r.dados.tomador.nome, doc: r.doc, valor: r.valor, descricao: preencher(r.dados.descricao, comp, r.dia), issRetido: r.dados.issRetido, aliquota: r.dados.aliquota, ...situacao(c, r, comp) })),
      cadastro: db.todos('SELECT * FROM notas_mensais WHERE cliente_id = ? AND (ate IS NULL OR ate >= ?) ORDER BY id', c.id, atual).map(ler).map((r) => ({ id: r.id, nome: r.dados.tomador.nome, doc: r.doc, email: r.dados.tomador.email, valor: r.valor, dia: r.dia, modelo: r.dados.descricao, issRetido: r.dados.issRetido, aliquota: r.dados.aliquota, desde: r.desde })) };
  }
  /** Emite as escolhidas, uma por vez. O que a pessoa viu na tela (valor e descrição) é o que sai na nota. */
  async function emitir(c, { comp, itens }, quem) {
    const l = listar(c, comp); exigir(!l.bloqueio, l.bloqueio, 409); exigir(Array.isArray(itens) && itens.length && itens.length <= 100 && new Set(itens.map((i) => i?.id)).size === itens.length, 'Escolha as notas a emitir');
    const plano = itens.map((i) => { const r = um(c, i.id); exigir(vale(r, comp), 'Cliente mensal encerrado', 409); exigir(Number.isSafeInteger(i.valor) && i.valor > 0, `Valor inválido para ${r.dados.tomador.nome}`); exigir(typeof i.descricao === 'string' && !/[{}]/.test(i.descricao), `Descrição inválida para ${r.dados.tomador.nome}`); return { r, i }; }), saida = [];
    for (const { r, i } of plano) {
      const s = situacao(c, r, comp), nome = r.dados.tomador.nome;
      if (['emitida', 'confirmando'].includes(s.estado)) { saida.push({ id: r.id, nome, estado: s.estado, numero: s.numero, repetida: true }); continue; }
      if (s.estado === 'existe' && i.mesmoAssim !== true) { saida.push({ id: r.id, nome, estado: 'existe', numero: s.numero }); continue; }
      try { const n = await motor.notas.emitir(c, { ...r.dados, valor: i.valor, descricao: i.descricao, data: dataDe(comp), pedido: prefixo(r.id, comp) + s.tentativa }, quem); saida.push({ id: r.id, nome, estado: n.estado === 'emitida' || n.estado === 'recusada' ? n.estado : 'confirmando', numero: n.numero, erro: n.erro }); }
      catch (e) { if (!e.status) console.error('[mensais]', e); saida.push({ id: r.id, nome, estado: 'recusada', erro: e.status ? e.message : 'Falha inesperada. Confira a lista antes de repetir.' }); }
    }
    avisar(c); return { notas: saida };
  }
  /** Pendência e um e-mail por mês enquanto houver nota mensal por emitir. */
  function avisar(c) {
    const atual = hoje().slice(0, 7);
    for (const comp of [somarMeses(atual, -1), atual]) {
      const f = comp < c.desde || motor.notas.impedimento(c) ? [] : doMes(c, comp).filter((r) => ['pendente', 'recusada'].includes(situacao(c, r, comp).estado));
      if (!f.length || (comp < atual && motor.dados.mes(c.id, comp)?.confirmada)) { motor.fechar(c, comp, 'NOTAS_MES'); continue; }
      const total = f.reduce((s, r) => s + r.valor, 0);
      motor.abrir(c, comp, 'NOTAS_MES', `Conferir e emitir ${f.length === 1 ? '1 nota mensal' : `${f.length} notas mensais`} de ${compBR(comp)}`, `${f.map((r) => r.dados.tomador.nome).join(', ')}. Total de ${reais(total)}.`, { unica: true });
      if (comp === atual) motor.enfileirar(c, `mensais:${c.id}:${comp}`, emailMensais(c, comp, f.length, total));
    }
  }
  return { listar, salvar, encerrar, emitir, avisar };
}
