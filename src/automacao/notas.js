// Notas de serviço (NFS-e nacional) emitidas pela própria empresa ou pela equipe. MEI e Simples Nacional.
// Regra central: a nota é gravada antes de sair e, sem resposta, o sistema nacional é consultado antes de qualquer repetição.
import { agoraISO, hoje, compBR, br } from '../nucleo/datas.js';
import { exigir } from '../nucleo/erro.js';
import { limparCnpj, cnpjValido, cpfValido, formatarCnpj, formatarDoc } from '../nucleo/documento.js';
import { reais } from '../nucleo/dinheiro.js';
import { criarPdf } from '../nucleo/pdf.js';
import { servico } from '../fiscal/servicos.js';
import { limiteMei } from '../fiscal/mei.js';
import { ANEXOS } from '../fiscal/simples.js';
import { tabela } from '../fiscal/tabelas-simples.js';
import { emailValido } from '../integracoes/smtp.js';
import { montarDps, montarCancelamento, assinar, limpo } from '../integracoes/nfse.js';
import { lerNfse } from '../integracoes/xml.js';

const SERIE = 500, ESPERA = 3 * 60e3, PENDENTES = "('enviando','incerta','cancelando')";
const val = (x, n) => new RegExp(`<(?:\\w+:)?${n}>([^<]*)<`).exec(x || '')?.[1];
export const MOTIVOS = { 1: 'Erro na emissão', 2: 'Serviço não prestado', 9: 'Outro motivo' };

export function criarNotas({ db, motor, sefin }) {
  const emUso = new Set(), real = !sefin.teste;
  const lerNota = (id) => { const n = db.um('SELECT * FROM notas WHERE id = ?', id); return n && { ...n, dados: JSON.parse(n.dados), cancelamento: n.cancelamento && JSON.parse(n.cancelamento) }; };
  const gravar = (n, s) => { const k = Object.keys(s); db.rodar(`UPDATE notas SET ${k.map((x) => x + ' = ?').join(', ')} WHERE id = ?`, ...Object.values(s), n.id); };
  const agora = () => { const h = hoje(), x = new Date(Date.parse(agoraISO()) - 3 * 3600e3 - 60e3).toISOString().slice(0, 19); return (x < h ? h + 'T00:00:00' : x) + '-03:00'; }; // um minuto de folga: a emissão não pode estar à frente do relógio deles
  const resumo = (n) => ({ id: n.id, estado: n.estado, numero: n.numero_nfse, chave: n.chave, data: n.data, valor: n.valor, tomador: n.dados.tomador && { doc: n.dados.tomador.doc, nome: n.dados.tomador.nome }, servico: n.dados.servico, descricao: n.dados.descricao, issRetido: n.dados.issRetido, erro: n.erro, quem: n.quem, criada_em: n.criada_em, motivoCancelamento: n.cancelamento?.texto });

  /** Motivo pelo qual esta empresa não pode emitir agora, ou null. */
  function impedimento(c) {
    if (!c.ativo) return 'A empresa está inativa na plataforma.';
    if (!['MEI', 'SIMPLES'].includes(c.regime)) return 'A emissão por aqui atende MEI e Simples Nacional. Para este regime, emita no portal nacional da NFS-e e importe o XML.';
    if (!/^\d{7}$/.test(c.cod_ibge || '')) return 'Falta o código do município no cadastro da empresa.';
    if (sefin.versao === '1.01' && !/^\d{14}$/.test(c.cnpj)) return 'O sistema nacional ainda não aceita CNPJ com letras nesta versão.';
    const x = db.um('SELECT valido_ate FROM certificados WHERE cliente_id = ?', c.id);
    if (sefin.exigeCertificado && !x) return 'Envie o certificado digital A1 da empresa para emitir notas.';
    if (sefin.exigeCertificado && x.valido_ate < hoje()) return 'O certificado digital da empresa venceu. Envie o novo.';
    return null;
  }
  /** Carga aproximada do Simples impressa na nota: a da última apuração ou a da primeira faixa do anexo. */
  function cargaSimples(c) {
    for (const a of db.todos('SELECT resultado FROM apuracoes WHERE cliente_id = ? AND resultado IS NOT NULL ORDER BY comp DESC LIMIT 6', c.id)) { const r = JSON.parse(a.resultado); if (r.regime === 'SIMPLES' && r.receita > 0 && r.total > 0) return Math.min(99.99, Math.round((r.total / r.receita) * 1e4) / 100); }
    const a = ['III', 'IV', 'V'].includes(c.config.anexo) ? c.config.anexo : 'III'; return tabela(hoje().slice(0, 7)).anexos[ANEXOS.includes(a) ? a : 'III'][0].aliquota;
  }
  function conferirData(c, data) {
    exigir(typeof data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data) && new Date(data + 'T00:00:00Z').toJSON()?.slice(0, 10) === data, 'Data do serviço inválida'); exigir(data <= hoje(), 'A data do serviço não pode ser futura');
    const comp = data.slice(0, 7); exigir(comp >= c.desde, `Use uma data a partir de ${compBR(c.desde)}, quando o acompanhamento começou`);
    // O grupo de CBS e IBS do Simples passa a ser exigido em 2027 e o esquema oficial dele ainda não foi publicado.
    exigir(!real || comp < '2027-01', 'As notas de 2027 mudam de formato (CBS e IBS) e esta versão ainda não o atende. Emita no portal nacional da NFS-e e importe o XML.', 409);
    if (c.regime === 'SIMPLES') { const a = db.um('SELECT estado FROM apuracoes WHERE cliente_id = ? AND comp = ?', c.id, comp); exigir(!motor.dados.mes(c.id, comp)?.confirmada && !['transmitindo', 'incerta', 'transmitida', 'concluida'].includes(a?.estado), `O faturamento de ${compBR(comp)} já foi fechado. Use a data de hoje ou peça a reabertura do mês.`, 409); }
  }
  function conferir(c, b) { const m = impedimento(c); exigir(!m, m, 409); conferirData(c, b.data); return conferirCorpo(c, b); }
  function conferirCorpo(c, b) {
    const s = servico(b.servico); exigir(s, 'Escolha o serviço na lista nacional'); exigir(!s.grupo && s.codigo !== '990101', 'Este serviço exige dados de obra ou de evento, que a plataforma ainda não preenche. Emita no portal nacional da NFS-e e importe o XML.');
    const descricao = limpo(b.descricao, 2001); exigir(typeof b.descricao === 'string' && descricao.length >= 3 && descricao.length <= 2000, 'Descreva o serviço (de 3 a 2.000 letras)');
    exigir(Number.isSafeInteger(b.valor) && b.valor > 0 && b.valor <= 1e11, 'Informe o valor do serviço');
    let tomador = null; const to = b.tomador;
    if (to) {
      const doc = limparCnpj(to.doc); exigir(doc.length === 11 ? cpfValido(doc) : cnpjValido(doc), 'CPF ou CNPJ do cliente inválido'); exigir(sefin.versao !== '1.01' || /^\d+$/.test(doc), 'O sistema nacional ainda não aceita CNPJ com letras nesta versão');
      exigir(doc.length === 11 || doc.slice(0, 8) !== c.cnpj.slice(0, 8), 'O cliente não pode ser a própria empresa'); const nome = limpo(to.nome, 300); exigir(nome.length >= 2, 'Informe o nome do cliente');
      exigir(!to.email || (emailValido(to.email) && to.email.length <= 80), 'E-mail do cliente inválido'); let endereco = null;
      if (to.endereco) { const e = to.endereco; endereco = { municipio: String(e.municipio || ''), cep: String(e.cep || '').replace(/\D/g, ''), logradouro: limpo(e.logradouro, 255), numero: limpo(e.numero, 60), complemento: limpo(e.complemento, 156), bairro: limpo(e.bairro, 60) }; if (!/^\d{7}$/.test(endereco.municipio) || !/^\d{8}$/.test(endereco.cep) || !endereco.logradouro) endereco = null; }
      tomador = { doc, nome, email: to.email ? String(to.email).trim().toLowerCase() : null, endereco };
    }
    const issRetido = b.issRetido === true; let aliquota = null;
    if (issRetido) {
      exigir(c.regime !== 'MEI', 'O MEI não sofre retenção de ISS'); exigir(tomador?.doc.length === 14, 'A retenção do ISS só existe quando o cliente é empresa'); exigir(tomador.endereco, 'Para reter o ISS, a nota precisa do endereço do cliente. Busque pelo CNPJ de novo.');
      aliquota = Number(b.aliquota); exigir(aliquota >= 2 && aliquota <= 5, 'A alíquota do ISS retido vai de 2% a 5%'); aliquota = Math.round(aliquota * 100) / 100;
    }
    const local = b.local ? String(b.local) : c.cod_ibge; exigir(/^[1-5]\d{6}$/.test(local), 'Código do município da prestação inválido (7 números do IBGE)');
    const codigoMunicipal = b.codigoMunicipal ? String(b.codigoMunicipal).trim() : null; exigir(!codigoMunicipal || /^\d{3}$/.test(codigoMunicipal), 'O código municipal do serviço tem 3 números');
    const im = b.im ? limpo(b.im, 16) : null; exigir(!im || (c.regime !== 'MEI' && im.length <= 15), 'Inscrição municipal inválida: o MEI não a informa');
    return { data: b.data, tomador, servico: s.codigo, descricao, valor: b.valor, issRetido, aliquota, local, codigoMunicipal, im };
  }
  const credencial = (c) => { const x = motor.cofreDe(c.cnpj); return x && { key: x.key, cert: x.cert }; };
  async function comTrava(n, f) { exigir(!emUso.has(n.id), 'Esta nota já está sendo processada. Aguarde.', 409); emUso.add(n.id); try { return await f(); } finally { emUso.delete(n.id); } }

  function concluir(c, n, chave, xml, recuperada = false) {
    const dps = /<(?:\w+:)?infDPS[\s\S]*/.exec(xml || '')?.[0], nossa = !recuperada || (Date.parse(val(dps, 'dhEmi')) === Date.parse(val(n.dps, 'dhEmi')) && Number(val(dps, 'vServ')) === Number(val(n.dps, 'vServ')));
    if (!nossa) { // outro sistema da empresa já usou este número nesta série: a próxima nota sai em outra série
      db.tx(() => { gravar(n, { estado: 'recusada', erro: 'Outro sistema já usou esta numeração. A série foi trocada: emita de novo.' }); db.rodar("UPDATE clientes SET config = json_set(config, '$.serieDps', ?) WHERE id = ?", n.serie + 1, c.id); }); return;
    }
    db.tx(() => {
      gravar(n, { estado: 'emitida', chave, xml, numero_nfse: lerNfse(xml, chave)?.numero || null, erro: null, emitida_em: agoraISO() }); const d = n.dados;
      motor.gravarDocumento(c, { tipo: 'NFSE', chave, comp: n.comp, numero: val(xml, 'nNFSe'), data: n.data, tomador: d.tomador?.nome, tomador_doc: d.tomador?.doc, descricao: d.descricao.slice(0, 300), valor: n.valor, anexo: c.regime === 'SIMPLES' && ['I', 'II'].includes(c.config.anexo) ? 'III' : null, tratamentos: d.issRetido ? ['ISS_RETIDO'] : [] }, 'emitida aqui');
      db.evento(c.id, n.comp, 'nota', `Nota de serviço ${val(xml, 'nNFSe') || ''} emitida: ${reais(n.valor)}${d.tomador ? ` para ${d.tomador.nome}` : ''}`); db.auditar(n.quem, 'nota_emitida', c.id, { nota: n.id, chave });
    });
  }
  function concluirCancelamento(c, n) { db.tx(() => { gravar(n, { estado: 'cancelada', cancelada_em: agoraISO(), erro: null }); motor.cancelar(c, n.chave); db.evento(c.id, n.comp, 'nota', `Nota de serviço ${n.numero_nfse || ''} cancelada: ${reais(n.valor)}`); db.auditar(n.cancelamento?.quem || null, 'nota_cancelada', c.id, { nota: n.id, chave: n.chave }); }); }

  async function emitir(c, b, quem) {
    exigir(typeof b.pedido === 'string' && /^[\w-]{16,64}$/.test(b.pedido), 'Pedido inválido');
    const repetida = db.um('SELECT id FROM notas WHERE cliente_id = ? AND pedido = ?', c.id, b.pedido); if (repetida) return resumo(lerNota(repetida.id)); // duplo clique ou nova tentativa da tela
    const d = conferir(c, b), cred = credencial(c);
    const n = db.tx(() => {
      const serie = c.config.serieDps || SERIE, numero = db.um('SELECT COALESCE(MAX(numero), 0) + 1 n FROM notas WHERE cliente_id = ? AND serie = ?', c.id, serie).n;
      const x = montarDps({ teste: sefin.teste, cnpj: c.cnpj, municipio: c.cod_ibge, mei: c.regime === 'MEI', im: d.im, serie, numero, emissao: agora(), data: d.data, tomador: d.tomador, servico: d.servico, codigoMunicipal: d.codigoMunicipal, descricao: d.descricao, localPrestacao: d.local, valor: d.valor, issRetido: d.issRetido, aliquota: d.aliquota, cargaSimples: c.regime === 'MEI' ? null : cargaSimples(c) }, sefin.versao);
      const id = Number(db.rodar("INSERT INTO notas (cliente_id, pedido, serie, numero, id_dps, estado, comp, data, valor, dados, dps, quem, criada_em, tentada_em) VALUES (?,?,?,?,?,'enviando',?,?,?,?,?,?,?,?)", c.id, b.pedido, serie, numero, x.id, d.data.slice(0, 7), d.data, d.valor, JSON.stringify(d), assinar(x, cred), quem, agoraISO(), agoraISO()).lastInsertRowid);
      db.auditar(quem, 'emitir_nota', c.id, { nota: id, valor: d.valor }); return lerNota(id);
    });
    await comTrava(n, async () => {
      try { const r = await sefin.emitir(n.dps, cred); concluir(c, n, r.chave, r.xml); }
      catch (e) {
        if (!e.nfse) { gravar(n, { estado: 'incerta' }); throw e; }
        if (!e.incerto && !e.codigos.includes('E0014')) { gravar(n, { estado: 'recusada', erro: e.message.slice(0, 1000) }); return; }
        gravar(n, { estado: 'incerta', erro: e.message.slice(0, 1000) }); await verificar(c, lerNota(n.id), cred);
      }
    });
    avisar(c); return resumo(lerNota(n.id));
  }
  async function verificar(c, n, cred) {
    const velha = Date.parse(agoraISO()) - Date.parse(n.tentada_em) >= ESPERA; // um pedido recém-enviado ainda pode estar chegando
    try {
      if (n.estado === 'cancelando') {
        if (await sefin.cancelada(n.chave, cred)) concluirCancelamento(c, n); else if (velha) gravar(n, { estado: 'emitida', erro: 'O pedido de cancelamento não chegou ao sistema nacional. A nota continua válida: peça de novo.' });
        return;
      }
      const chave = await sefin.consultarDps(n.id_dps, cred);
      if (chave) concluir(c, n, chave, await sefin.baixar(chave, cred), true); else if (velha) gravar(n, { estado: 'recusada', erro: 'A nota não chegou ao sistema nacional e não foi emitida. Pode emitir de novo.' });
    } catch (e) { if (!e.nfse) throw e; gravar(n, { erro: e.message.slice(0, 1000) }); }
  }
  function avisar(c) {
    const k = db.um(`SELECT COUNT(*) n FROM notas WHERE cliente_id = ? AND estado IN ${PENDENTES}`, c.id).n;
    if (k) motor.abrir(c, '', 'NOTA', 'Nota de serviço sem confirmação', 'O sistema nacional não respondeu. A plataforma confere sozinha a cada verificação; não emita outra nota igual até a confirmação.', { gravidade: 'alta' }); else motor.fechar(c, '', 'NOTA');
  }
  /** Confere no sistema nacional as notas e os cancelamentos sem resposta. */
  async function resolver(clienteId) {
    const l = db.todos(`SELECT id FROM notas WHERE cliente_id = ? AND estado IN ${PENDENTES} ORDER BY id`, clienteId); if (!l.length) return;
    const c = motor.dados.cliente(clienteId), cred = credencial(c); if (sefin.exigeCertificado && !cred) return;
    for (const { id } of l) { if (emUso.has(id)) continue; const n = lerNota(id); if (n.estado === 'enviando') gravar(n, { estado: 'incerta' }); await comTrava(n, () => verificar(c, lerNota(id), cred)); }
    avisar(c);
  }
  async function cancelar(c, n, { motivo, texto }, quem) {
    exigir(n.estado === 'emitida', 'Só uma nota emitida pode ser cancelada', 409); exigir(MOTIVOS[motivo], 'Escolha o motivo'); const t = limpo(texto, 256); exigir(typeof texto === 'string' && t.length >= 15 && t.length <= 255, 'Explique o cancelamento (de 15 a 255 letras)');
    const m = impedimento(c); exigir(!m || !['MEI', 'SIMPLES'].includes(c.regime), m, 409); const cred = credencial(c); exigir(cred || !sefin.exigeCertificado, 'Envie o certificado digital A1 da empresa', 409);
    await comTrava(n, async () => {
      const xml = assinar(montarCancelamento({ teste: sefin.teste, cnpj: c.cnpj, chave: n.chave, quando: agora(), motivo, texto: t }, sefin.versao), cred);
      gravar(n, { estado: 'cancelando', erro: null, tentada_em: agoraISO(), cancelamento: JSON.stringify({ motivo, texto: t, quem }) }); db.auditar(quem, 'cancelar_nota', c.id, { nota: n.id, motivo, texto: t }); n = lerNota(n.id);
      try { await sefin.cancelar(n.chave, xml, cred); concluirCancelamento(c, n); }
      catch (e) {
        if (!e.nfse) throw e; const ja = e.incerto ? null : await sefin.cancelada(n.chave, cred).catch(() => false);
        if (ja) concluirCancelamento(c, n); else if (ja === false) gravar(n, { estado: 'emitida', erro: 'Cancelamento recusado: ' + e.message.slice(0, 900) }); else { gravar(n, { erro: e.message.slice(0, 1000) }); await verificar(c, lerNota(n.id), cred); }
      }
    });
    avisar(c); return resumo(lerNota(n.id));
  }
  function listar(c) {
    const l = db.todos('SELECT id FROM notas WHERE cliente_id = ? ORDER BY id DESC LIMIT 300', c.id).map((x) => lerNota(x.id)), u = l.find((n) => n.estado === 'emitida') || l[0], clientes = new Map(), x = db.um('SELECT titular, valido_ate FROM certificados WHERE cliente_id = ?', c.id), ano = hoje().slice(0, 4);
    for (const n of l) { const t = n.dados.tomador; if (t && n.estado !== 'recusada' && !clientes.has(t.doc)) clientes.set(t.doc, t); }
    return { impedimento: impedimento(c), ambiente: real ? 'producao' : sefin.simulada ? 'simulado' : 'teste', exigeCertificado: sefin.exigeCertificado, certificado: x, municipio: { codigo: c.cod_ibge, nome: c.municipio, uf: c.uf }, notas: l.map(resumo), clientes: [...clientes.values()].slice(0, 100), motivos: MOTIVOS,
      padrao: u ? { servico: u.dados.servico, descricao: u.dados.descricao, codigoMunicipal: u.dados.codigoMunicipal, im: u.dados.im } : null,
      mei: c.regime === 'MEI' ? { ano, limite: limiteMei({ inicio: c.inicio_atividade, ano, caminhoneiro: c.config.caminhoneiro }), emitido: db.um("SELECT COALESCE(SUM(valor), 0) v FROM documentos WHERE cliente_id = ? AND cancelado = 0 AND comp LIKE ? || '-%'", c.id, ano).v } : null };
  }
  /** Resumo em PDF. O DANFSe oficial, com QR Code, é obtido no portal nacional pela chave. */
  function pdf(c, n) {
    exigir(n.chave && n.xml, 'Esta nota não foi emitida', 409); const d = n.dados, p = criarPdf({ titulo: `NFS-e ${n.numero_nfse}`, marca: n.estado === 'cancelada' ? 'CANCELADA' : sefin.simulada ? 'SIMULAÇÃO' : real ? null : 'TESTE' });
    p.texto('Resumo da NFS-e', { t: 18, b: true }); if (!real) p.texto('Sem valor fiscal: nota gerada em ambiente de teste.', { cor: '0.7 0.1 0.1', b: true }); if (n.estado === 'cancelada') p.texto(`Nota cancelada: ${n.cancelamento?.texto || 'cancelamento registrado no sistema nacional'}`, { cor: '0.7 0.1 0.1', b: true });
    p.espaco().linha('Número', n.numero_nfse || '-', { b: true }).linha('Data do serviço', br(n.data)).linha('Emitida em', br(val(n.dps, 'dhEmi')?.slice(0, 10))).texto('Chave de acesso').texto(n.chave, { b: true });
    p.espaco().texto('Prestador', { t: 12, b: true }).regua().texto(c.razao).texto(`CNPJ ${formatarCnpj(c.cnpj)}, ${c.municipio || ''}/${c.uf || ''}`).texto(c.regime === 'MEI' ? 'Microempreendedor Individual (MEI)' : 'Optante pelo Simples Nacional');
    p.espaco().texto('Cliente', { t: 12, b: true }).regua(); if (d.tomador) { p.texto(d.tomador.nome).texto(`${d.tomador.doc.length === 11 ? 'CPF' : 'CNPJ'} ${formatarDoc(d.tomador.doc)}`); const e = d.tomador.endereco; if (e) p.texto([e.logradouro, e.numero, e.complemento, e.bairro, `CEP ${e.cep}`].filter(Boolean).join(', ')); } else p.texto('Não identificado');
    p.espaco().texto('Serviço', { t: 12, b: true }).regua().texto(`${n.dados.servico.replace(/^(..)(..)(..)$/, '$1.$2.$3')} ${servico(d.servico)?.descricao || ''}`, { t: 9 }).espaco(4).texto(d.descricao); p.espaco().regua().linha('Valor do serviço', reais(n.valor), { t: 12, b: true });
    if (d.issRetido) { const r = Math.round((n.valor * Math.round(d.aliquota * 100)) / 1e4); p.linha(`ISS retido pelo cliente (${d.aliquota.toLocaleString('pt-BR')}%)`, reais(r)).linha('Valor a receber', reais(n.valor - r), { b: true }); }
    return p.espaco().texto(sefin.simulada ? 'Simulação: esta nota não existe no sistema nacional.' : 'Documento de apoio. Confira a autenticidade e baixe o DANFSe oficial em www.nfse.gov.br/ConsultaPublica com a chave de acesso.', { t: 8, cor: '0.4 0.45 0.5' }).fim();
  }
  return { emitir, cancelar, resolver, listar, pdf, nota: lerNota, resumo, impedimento, conferirData, conferirCorpo };
}
