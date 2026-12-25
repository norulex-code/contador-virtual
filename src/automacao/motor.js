// Ciclo automático: sincroniza notas, apura, confere com a Receita, transmite, emite, envia, lembra e acompanha o pagamento.
// Cada passo é idempotente: pode ser interrompido e repetido sem declarar nem cobrar em dobro.
import { createHash } from 'node:crypto';
import { hoje, agoraISO, compAnterior, somarMeses, intervalo, diasEntre, somarDias, compBR, br } from '../nucleo/datas.js';
import { reais, soma } from '../nucleo/dinheiro.js';
import { exigir, ErroHttp } from '../nucleo/erro.js';
import { limparCnpj, cnpjValido } from '../nucleo/documento.js';
import { criarDados } from './dados.js';
import * as msg from './mensagens.js';
import { sugerirPorCnae, enquadramentoCerto } from '../fiscal/cnae.js';
import { regimeDoCadastro } from '../integracoes/cadastro.js';
import { vencimento, CODIGO_DARF } from '../fiscal/agenda.js';
import { ULTIMO_PA_PGDASD } from '../integracoes/receita.js';
import { lerNfse, lerCancelamentoNfse } from '../integracoes/xml.js';
import { emailValido } from '../integracoes/smtp.js';
import { SefinSimulada } from '../integracoes/nfse.js';
import { criarNotas } from './notas.js';
import { criarMensais } from './mensais.js';

const MINIMO = 10_00; // DAS e DARF abaixo de R$ 10 não são emitidos: acumulam
const MANTER = new Set(['ENVIO', 'CERTIFICADO', 'MENSAGEM', 'ISS', 'CBS_IBS', 'EMAIL', 'NFSE', 'DCTFWEB', 'INADIMPLENTE', 'MINIMO', 'SITUACAO', 'NOTAS_MES']);

export function criarMotor({ db, receita, cofre, enviarEmail = null, baixarNfse = null, consultarCnpj, sefin = null, escritorio = 'Escritório contábil', url = '' }) {
  const dados = criarDados(db), ocupados = new Map(), simulado = receita.simulado;

  // ---------- exceções ----------
  function abrir(c, comp, codigo, titulo, detalhe, { gravidade = 'media', aprovavel = false, unica = false } = {}) {
    detalhe = detalhe.replace(/\b(20\d\d)-(\d\d)\b(?!-)/g, '$2/$1');
    if (unica && db.um('SELECT 1 FROM excecoes WHERE cliente_id = ? AND comp = ? AND codigo = ? AND resolvida_por IS NOT NULL AND detalhe = ?', c.id, comp, codigo, detalhe)) return;
    db.rodar(`INSERT INTO excecoes (cliente_id, comp, codigo, gravidade, titulo, detalhe, aprovavel, criada_em) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (cliente_id, comp, codigo) WHERE resolvida_em IS NULL DO UPDATE SET titulo = excluded.titulo, detalhe = excluded.detalhe, gravidade = excluded.gravidade, aprovavel = excluded.aprovavel`, c.id, comp, codigo, gravidade, titulo, detalhe, aprovavel ? 1 : 0, agoraISO());
  }
  const fechar = (c, comp, codigo, por = null) => db.rodar('UPDATE excecoes SET resolvida_em = ?, resolvida_por = ? WHERE cliente_id = ? AND comp = ? AND codigo = ? AND resolvida_em IS NULL', agoraISO(), por, c.id, comp, codigo);

  // ---------- arquivos, guias e envios ----------
  const arquivo = (c, comp, tipo, nome, conteudo) => Number(db.rodar('INSERT INTO arquivos (cliente_id, comp, tipo, nome, mime, conteudo, criado_em) VALUES (?,?,?,?,?,?,?)', c.id, comp, tipo, nome, 'application/pdf', conteudo, agoraISO()).lastInsertRowid);
  function enfileirar(c, chave, { assunto, texto }, guiaId = null) {
    if (!emailValido(c.email)) { abrir(c, '', 'EMAIL', 'Cliente sem e-mail para receber guias', 'Informe o e-mail do cliente. Nada é enviado para o endereço do cadastro público, que costuma ser do contador anterior.', { gravidade: 'alta' }); return false; }
    fechar(c, '', 'EMAIL');
    db.rodar('INSERT OR IGNORE INTO envios (chave, cliente_id, guia_id, destino, assunto, texto, criado_em) VALUES (?,?,?,?,?,?,?)', chave, c.id, guiaId, c.email, assunto, texto, agoraISO());
    return true;
  }
  const guiaAtual = (c, comp, tipo) => db.um("SELECT * FROM guias WHERE cliente_id = ? AND comp = ? AND tipo = ? AND estado <> 'substituida'", c.id, comp, tipo);
  function gravarGuia(c, comp, tipo, descricao, g, codigo = null) {
    return db.tx(() => {
      db.rodar("UPDATE guias SET estado = 'substituida' WHERE cliente_id = ? AND comp = ? AND tipo = ? AND estado <> 'substituida'", c.id, comp, tipo);
      const a = arquivo(c, comp, 'GUIA', `${tipo}_${comp}_${c.cnpj}.pdf`, g.pdf);
      const id = Number(db.rodar(`INSERT INTO guias (cliente_id, comp, tipo, codigo, descricao, valor, multa, juros, vencimento, pagar_ate, numero, linha, origem, estado, arquivo_id, emitida_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'emitida',?,?)`,
        c.id, comp, tipo, codigo, descricao, g.total, g.multa || 0, g.juros || 0, g.vencimento, g.pagarAte || g.vencimento, g.numero, g.linha, simulado ? 'simulada' : 'oficial', a, agoraISO()).lastInsertRowid);
      db.evento(c.id, comp, 'guia', `${descricao} emitida: ${reais(g.total)}, vence em ${br(g.vencimento)}`);
      enviarGuia(c, id);
      return id;
    });
  }
  function enviarGuia(c, id, sufixo = '') { const g = db.um('SELECT * FROM guias WHERE id = ?', id); return enfileirar(c, `guia:${id}${sufixo}`, msg.emailGuia(c, g), id); }

  // ---------- apuração ----------
  function apuracao(c, comp) {
    db.rodar('INSERT OR IGNORE INTO apuracoes (cliente_id, comp, atualizada_em) VALUES (?,?,?)', c.id, comp, agoraISO());
    return db.um('SELECT * FROM apuracoes WHERE cliente_id = ? AND comp = ?', c.id, comp);
  }
  const mudar = (a, campos) => { const k = Object.keys(campos); db.rodar(`UPDATE apuracoes SET ${k.map((x) => x + ' = ?').join(', ')}, atualizada_em = ? WHERE id = ?`, ...Object.values(campos), agoraISO(), a.id); Object.assign(a, campos); };

  function receitaConfirmada(c, comp) {
    const m = dados.mes(c.id, comp);
    if (m?.confirmada) return true;
    // Quem fatura só por NFS-e nacional e tem certificado dispensa confirmação, com sincronização feita depois do fim do mês.
    if (c.config.fonteCompleta && c.sinc_nfse_em && c.sinc_nfse_em.slice(0, 10) >= somarMeses(comp, 1) + '-02') { confirmar(c, comp, 'automático (NFS-e nacional)'); return true; }
    return false;
  }
  function confirmar(c, comp, quem) {
    db.rodar(`INSERT INTO competencias (cliente_id, comp, confirmada, confirmada_por, confirmada_em) VALUES (?,?,1,?,?) ON CONFLICT (cliente_id, comp) DO UPDATE SET confirmada = 1, confirmada_por = excluded.confirmada_por, confirmada_em = excluded.confirmada_em`, c.id, comp, quem, agoraISO());
    db.evento(c.id, comp, 'receita', `Faturamento confirmado por ${quem}: ${reais(soma(dados.documentos(c, comp).map((g) => g.valor)))}`);
  }
  function motivosDeRevisao(c, comp, r, a) {
    const m = [];
    if (!c.primeira_ok) m.push('É a primeira apuração desta empresa na plataforma.');
    if (c.modo === 'revisao') m.push('O cliente está no modo com revisão.');
    if (c.regime === 'REAL') m.push('Lucro Real sempre passa por conferência da escrituração.');
    if (a.retificar) m.push('Esta declaração retifica a anterior.');
    if (r.receita !== undefined) {
      const ant = intervalo(somarMeses(comp, -6), somarMeses(comp, -1)).map((x) => dados.fechado(c, x)).filter(Boolean).map((x) => x.interno + x.externo), media = ant.length ? soma(ant) / ant.length : 0;
      if (ant.length >= 3 && media > 0 && (r.receita > media * 3 || r.receita < media / 3)) m.push(`O faturamento de ${reais(r.receita)} foge do padrão: a média recente é de ${reais(Math.round(media))}.`);
    }
    return m;
  }
  /** Devolve true se pode seguir. A aprovação vale só para o total que a pessoa viu. */
  function liberar(c, comp, a, motivos, total) {
    if (!motivos.length || (a.aprovada_por && a.aprovada_total === total)) { fechar(c, comp, 'APROVACAO'); return true; }
    mudar(a, { estado: 'revisao' });
    abrir(c, comp, 'APROVACAO', `Conferir e aprovar: ${reais(total)}`, motivos.join(' '), { aprovavel: true, gravidade: 'alta' });
    if (c.config.autonomo) enfileirar(c, `autorizar:${c.id}:${comp}:${total}`, msg.emailAutorizar(c, comp, total));
    return false;
  }

  async function simples(c, comp, a) {
    if (comp > ULTIMO_PA_PGDASD) {
      const r = dados.calcular(c, comp); mudar(a, { resultado: JSON.stringify(r), total: r.total, estado: 'revisao' });
      abrir(c, comp, 'PGDASD_2027', 'Transmita pelo portal do Simples Nacional', `O DAS calculado é de ${reais(r.total)}. O PGDAS-D 2027 tem API própria no Receita Integra, prevista para janeiro de 2027 e ainda não publicada. Até ela ser integrada, a entrega é manual; depois registre a guia na ficha da empresa.`, { gravidade: 'alta' });
      return;
    }
    // Uma transmissão sem resposta nunca é repetida às cegas: primeiro se pergunta à Receita.
    let jaDeclarada = null;
    if (['transmitindo', 'incerta'].includes(a.estado) || (a.estado !== 'transmitida' && !a.retificar && !a.hash)) {
      const s = (await receita.situacaoPgdasd(c, comp.slice(0, 4)))[comp], nossa = ['transmitindo', 'incerta'].includes(a.estado);
      acessoOk(c);
      if (nossa && a.retificar && s?.numero === a.declaracao_id) { mudar(a, { estado: 'aberta' }); }
      else if (s?.declarado) jaDeclarada = { nossa, numero: s.numero };
      else if (nossa) { mudar(a, { estado: 'aberta' }); db.evento(c.id, comp, 'declaracao', 'A Receita não registrou a transmissão anterior; ela será refeita'); }
    }
    if (jaDeclarada) {
      mudar(a, { estado: 'transmitida', declaracao_id: jaDeclarada.numero, transmitida_em: agoraISO(), retificar: 0 });
      db.evento(c.id, comp, 'declaracao', jaDeclarada.nossa ? 'A Receita confirmou o recebimento da declaração' : 'A declaração desta competência já havia sido entregue fora da plataforma');
      if (jaDeclarada.nossa) { primeiraOk(c); if (a.resultado) arquivo(c, comp, 'MEMORIA', `Memoria_${comp}_${c.cnpj}.pdf`, msg.memoria(c, JSON.parse(a.resultado), { escritorio, simulado })); }
    }
    if (a.estado !== 'transmitida') {
      const r = dados.calcular(c, comp), hash = createHash('sha256').update(JSON.stringify([r, a.retificar])).digest('hex');
      const pedido = { cliente: c, comp, receitas: dados.documentos(c, comp), folhas: r.fatorR ? dados.folhas12(c, comp) : [], retificadora: !!a.retificar };
      if (a.hash !== hash) { // cada consulta é cobrada: só recalcula na Receita quando algo mudou
        const o = await receita.declarar(pedido); acessoOk(c);
        mudar(a, { resultado: JSON.stringify(r), total: r.total, oficial: JSON.stringify({ valores: o.valores, tributos: o.tributos }), total_oficial: o.total, hash });
      }
      const motivos = motivosDeRevisao(c, comp, r, a), dif = a.total_oficial - r.total;
      if (Math.abs(dif) > 5) motivos.unshift(`O cálculo da Receita (${reais(a.total_oficial)}) difere do nosso (${reais(r.total)}) em ${reais(Math.abs(dif))}.`);
      if (!liberar(c, comp, a, motivos, a.total_oficial)) return;
      mudar(a, { estado: 'transmitindo' });
      try {
        const t = await receita.declarar({ ...pedido, transmitir: true, comparar: JSON.parse(a.oficial).valores.filter((v) => v.valor > 0) });
        if (!t.id) throw Object.assign(new Error('A Receita não devolveu o número da declaração'), { incerto: true, serpro: true });
        db.tx(() => {
          mudar(a, { estado: 'transmitida', declaracao_id: t.id, transmitida_em: agoraISO(), total_oficial: t.total, retificar: 0 });
          if (t.declaracao) arquivo(c, comp, 'DECLARACAO', `PGDASD_${comp}_${c.cnpj}.pdf`, t.declaracao);
          if (t.recibo) arquivo(c, comp, 'RECIBO', `Recibo_PGDASD_${comp}_${c.cnpj}.pdf`, t.recibo);
          arquivo(c, comp, 'MEMORIA', `Memoria_${comp}_${c.cnpj}.pdf`, msg.memoria(c, r, { escritorio, simulado }));
          db.evento(c.id, comp, 'declaracao', `PGDAS-D transmitido, número ${t.id}`);
          primeiraOk(c);
        });
      } catch (e) { mudar(a, { estado: e.incerto ? 'incerta' : 'aberta' }); throw e; }
    }
    const v = a.total_oficial;
    if (v === 0) { enfileirar(c, `semguia:${c.id}:${comp}`, msg.emailSemGuia(c, comp)); mudar(a, { estado: 'concluida' }); return; }
    if (v != null && v < MINIMO) { abrir(c, comp, 'MINIMO', `DAS de ${reais(v)} abaixo do mínimo`, 'Valores abaixo de R$ 10,00 não geram guia e são somados ao próximo período.', { gravidade: 'baixa', unica: true }); mudar(a, { estado: 'concluida' }); return; }
    gravarGuia(c, comp, 'DAS', 'DAS do Simples Nacional', await receita.das(c, comp));
    mudar(a, { estado: 'concluida' });
  }
  async function mei(c, comp, a) {
    const r = dados.calcular(c, comp); mudar(a, { resultado: JSON.stringify(r), total: r.total });
    const g = await receita.dasMei(c, comp); acessoOk(c);
    gravarGuia(c, comp, 'DAS', 'DAS-MEI', g); mudar(a, { estado: 'concluida', total_oficial: g.total });
  }
  async function normal(c, comp, a) {
    const r = dados.calcular(c, comp); mudar(a, { resultado: JSON.stringify(r), total: r.total });
    if (!liberar(c, comp, a, motivosDeRevisao(c, comp, r, a), r.total)) return;
    const nomes = { PIS: 'DARF PIS', COFINS: 'DARF Cofins', IRPJ: 'DARF IRPJ trimestral', CSLL: 'DARF CSLL trimestral' };
    for (const t of ['PIS', 'COFINS', 'IRPJ', 'CSLL']) {
      const valor = r.tributos[t] || 0;
      if (!valor || guiaAtual(c, comp, t)) continue;
      if (valor < MINIMO) { abrir(c, comp, 'MINIMO', `${nomes[t]} de ${reais(valor)} abaixo do mínimo`, 'Some este valor ao próximo período de apuração.', { gravidade: 'baixa', unica: true }); continue; }
      const codigo = CODIGO_DARF[c.regime][t];
      const g = await receita.darf(c, { comp, codigo, valor, vencimento: vencimento(t, comp), trimestral: t === 'IRPJ' || t === 'CSLL', descricao: `${nomes[t]} ${compBR(comp)}` }); acessoOk(c);
      gravarGuia(c, comp, t, nomes[t], g, codigo);
    }
    if (r.tributos.ISS) abrir(c, comp, 'ISS', `Emitir a guia de ISS: ${reais(r.tributos.ISS)}`, `Cada prefeitura tem o próprio sistema. Emita no portal de ${c.municipio || 'seu município'} e registre a guia na ficha da empresa.`, { unica: true });
    if (r.tributos.CBS) abrir(c, comp, 'CBS_IBS', `CBS e IBS estimados: ${reais(r.tributos.CBS + r.tributos.IBS)}`, `Confira a apuração assistida da Receita e do Comitê Gestor e emita a guia por lá. Vencimento do saldo estimado: ${br(vencimento('CBS', comp))}.`, { gravidade: 'alta', unica: true });
    db.tx(() => { if (!db.um("SELECT 1 FROM arquivos WHERE cliente_id = ? AND comp = ? AND tipo = 'MEMORIA'", c.id, comp)) arquivo(c, comp, 'MEMORIA', `Memoria_${comp}_${c.cnpj}.pdf`, msg.memoria(c, r, { escritorio, simulado })); mudar(a, { estado: 'concluida' }); primeiraOk(c);
      if (r.trimestral?.prejuizoFinal !== undefined) { c.config.prejuizo = r.trimestral.prejuizoFinal; c.config.baseNegativa = r.trimestral.baseNegativaFinal; db.rodar('UPDATE clientes SET config = ? WHERE id = ?', JSON.stringify(c.config), c.id); } });
  }
  const primeiraOk = (c) => { if (!c.primeira_ok) { db.rodar('UPDATE clientes SET primeira_ok = 1 WHERE id = ?', c.id); c.primeira_ok = 1; } };
  const acessoOk = (c) => { if (!c.acesso_em || c.acesso_erro) db.rodar('UPDATE clientes SET acesso_em = ?, acesso_erro = NULL WHERE id = ?', agoraISO(), c.id); c.acesso_em ||= agoraISO(); c.acesso_erro = null; fechar(c, '', 'ACESSO'); };

  /** Processa uma competência de um cliente. Devolve o estado final. */
  async function processar(id, comp) {
    const c = dados.cliente(id); exigir(c, 'Cliente não encontrado', 404);
    exigir(comp <= compAnterior(), 'A competência ainda não terminou'); exigir(comp >= c.desde, 'Competência anterior ao início do acompanhamento');
    if (ocupados.has(id)) throw new ErroHttp(409, 'Este cliente já está sendo processado');
    ocupados.set(id, true);
    const abertas = db.todos('SELECT codigo FROM excecoes WHERE cliente_id = ? AND comp = ? AND resolvida_em IS NULL', id, comp).map((x) => x.codigo), novas = new Set();
    const parar = (codigo, titulo, detalhe, o) => { novas.add(codigo); abrir(c, comp, codigo, titulo, detalhe, o); };
    const a = apuracao(c, comp);
    try {
      if (a.estado === 'concluida') return a.estado;
      if (c.regime === 'INDEFINIDO') { parar('REGIME', 'Escolher o regime tributário', 'O cadastro público não informa se a empresa é do Lucro Presumido ou do Lucro Real. Escolha o regime na ficha do cliente.', { gravidade: 'alta' }); return a.estado; }
      if (!c.inicio_atividade) { parar('CADASTRO', 'Informar o início de atividade', 'A data de início define os limites e a receita acumulada.', { gravidade: 'alta' }); return a.estado; }
      if (!c.classificacao_ok && enquadramentoCerto(c)) { db.tx(() => { db.rodar('UPDATE clientes SET classificacao_ok = 1 WHERE id = ?', id); db.auditar('sistema', 'enquadrar_automatico', id, { cnae: c.cnae, anexo: 'IV' }); db.evento(id, null, 'cadastro', 'Enquadramento automático: advocacia no Simples, Anexo IV'); }); c.classificacao_ok = 1; }
      if (c.regime !== 'MEI' && !c.classificacao_ok && !['transmitindo', 'incerta', 'transmitida'].includes(a.estado)) { parar('CLASSIFICACAO', 'Confirmar o enquadramento da atividade', `Sugestão pelo CNAE ${c.cnae}: ${c.regime === 'SIMPLES' ? `Anexo ${c.config.anexo === 'FATOR_R' ? 'III ou V, pelo Fator R' : c.config.anexo}` : `presunção de ${c.config.presuncao}`}. ${c.config.nota || ''}`, { gravidade: 'alta' }); return a.estado; }
      if (c.regime !== 'MEI' && !receitaConfirmada(c, comp)) {
        parar('FATURAMENTO', `Aguardando o faturamento de ${compBR(comp)}`, 'O cliente recebeu o pedido de confirmação por e-mail. Você também pode importar as notas ou confirmar na ficha.');
        enfileirar(c, `pedir:${id}:${comp}`, msg.emailPedido(c, comp));
        const primeiro = db.um('SELECT criado_em FROM envios WHERE chave = ?', `pedir:${id}:${comp}`);
        if (primeiro && diasEntre(primeiro.criado_em.slice(0, 10), hoje()) >= 5) enfileirar(c, `pedir2:${id}:${comp}`, msg.emailPedido(c, comp));
        return a.estado;
      }
      await ({ MEI: mei, SIMPLES: simples }[c.regime] || normal)(c, comp, a);
      return a.estado;
    } catch (e) {
      if (e.serpro) {
        if (e.semAcesso) { db.rodar('UPDATE clientes SET acesso_erro = ? WHERE id = ?', `${hoje()} ${e.message}`, id);
          abrir(c, '', 'ACESSO', 'Sem acesso aos serviços da Receita', c.acesso === 'certificado' ? `O certificado do cliente não foi aceito: ${e.message}` : `Peça ao cliente a procuração eletrônica para o CNPJ do escritório no portal de serviços da Receita, com os serviços do Simples Nacional, DCTFWeb, Sicalc e Caixa Postal. Resposta: ${e.message}`, { gravidade: 'alta' }); }
        else parar('RECEITA', e.incerto ? 'Transmissão sem resposta da Receita' : 'A Receita recusou ou não respondeu', e.incerto ? 'A plataforma vai consultar a Receita antes de tentar de novo, para não declarar em dobro.' : e.message, { gravidade: 'alta' });
        return a.estado;
      }
      if (e.codigo) { parar(e.codigo, { HISTORICO_INCOMPLETO: 'Completar o histórico de faturamento', FOLHA_INCOMPLETA: 'Completar a folha de pagamento', SUBLIMITE: 'Sublimite do Simples ultrapassado', EXCLUIDA: 'Empresa fora do Simples Nacional', LIMITE: 'Limite do Simples ultrapassado' }[e.codigo] || 'A apuração precisa de atenção', e.message, { gravidade: 'alta' }); return a.estado; }
      throw e;
    } finally {
      for (const k of abertas) if (!novas.has(k) && !MANTER.has(k) && !['APROVACAO', 'PGDASD_2027'].includes(k)) fechar(c, comp, k);
      if (['concluida', 'transmitida'].includes(a.estado)) { fechar(c, comp, 'APROVACAO'); fechar(c, comp, 'PGDASD_2027'); }
      ocupados.delete(id);
    }
  }

  // ---------- rotinas diárias ----------
  const cofreDe = (cnpj) => { const x = db.um('SELECT * FROM certificados WHERE cnpj = ?', cnpj); return x && { ...JSON.parse(cofre.abrir(x.cofre, `cert:${x.cliente_id}`)), cnpj: x.cnpj, titular: x.titular, valido_ate: x.valido_ate }; };
  function gravarDocumento(c, d, origem) {
    const r = db.rodar(`INSERT OR IGNORE INTO documentos (cliente_id, comp, tipo, chave, numero, data, tomador, tomador_doc, descricao, valor, anexo, mercado, tratamentos, origem, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      c.id, d.comp, d.tipo, d.chave, d.numero || null, d.data || null, d.tomador || null, d.tomador_doc || null, d.descricao || null, d.valor, d.anexo || null, d.mercado || 'interno', JSON.stringify(d.tratamentos || []), origem, agoraISO());
    if (r.changes) aposMudanca(c, d.comp);
    return r.changes > 0;
  }
  /** Nota de antes do acompanhamento: fica só no resumo por cliente. A nota em XML substitui a mesma nota digitada. */
  function gravarAnterior(c, d, manual = false) {
    if (db.um("SELECT 1 FROM documentos WHERE cliente_id = ? AND chave IN (?, ? || '-ST')", c.id, d.chave, d.chave)) return false;
    if (!manual) db.rodar('DELETE FROM notas_anteriores WHERE cliente_id = ? AND manual = 1 AND numero = ? AND substr(comp, 1, 4) = ? AND valor = ?', c.id, d.numero || '', d.comp.slice(0, 4), d.valor);
    return db.rodar('INSERT OR IGNORE INTO notas_anteriores (cliente_id, comp, chave, numero, data, tomador, tomador_doc, descricao, valor, manual, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?)', c.id, d.comp, d.chave, d.numero || null, d.data || null, d.tomador || null, d.tomador_doc || null, d.descricao || null, d.valor, manual ? 1 : 0, agoraISO()).changes > 0;
  }
  /** Nota nova ou cancelada depois da entrega: avisa que pode ser preciso retificar. */
  function aposMudanca(c, comp) {
    const a = db.um('SELECT estado FROM apuracoes WHERE cliente_id = ? AND comp = ?', c.id, comp);
    if (a && ['transmitida', 'concluida', 'transmitindo', 'incerta'].includes(a.estado) && c.regime !== 'MEI') abrir(c, comp, 'SITUACAO', 'As notas mudaram depois da apuração', 'Uma nota foi incluída ou cancelada depois da entrega. Confira se é preciso retificar.', { gravidade: 'alta' });
  }
  function cancelar(c, chave) { db.rodar("UPDATE notas SET estado = 'cancelada', cancelada_em = ? WHERE cliente_id = ? AND chave = ? AND estado IN ('emitida','cancelando')", agoraISO(), c.id, chave); const antiga = db.rodar('UPDATE notas_anteriores SET cancelado = 1 WHERE cliente_id = ? AND chave = ? AND cancelado = 0', c.id, chave).changes > 0; const d = db.um('SELECT * FROM documentos WHERE cliente_id = ? AND chave = ? AND cancelado = 0', c.id, chave); if (!d) return antiga; db.rodar('UPDATE documentos SET cancelado = 1 WHERE id = ?', d.id); aposMudanca(c, d.comp); return true; }

  async function sincronizarNfse(id, forcar = false) {
    const c = dados.cliente(id), x = cofreDe(c.cnpj);
    if (!baixarNfse || !x || c.regime === 'MEI' || (!forcar && c.sinc_nfse_em?.slice(0, 10) === agoraISO().slice(0, 10))) return 0;
    let n = 0, nsu = c.nsu_nfse;
    try {
      for (let i = 0; i < 200; i++) {
        const l = await baixarNfse({ cnpj: c.cnpj, nsu, key: x.key, cert: x.cert });
        if (!l.length) break;
        const ultimo = Math.max(nsu, ...l.map((d) => d.nsu));
        db.tx(() => {
          for (const d of l) {
            if (d.tipo === 'NFSE') { const nf = lerNfse(d.xml, d.chave); if (nf?.emitente === c.cnpj && nf.comp < c.desde) gravarAnterior(c, nf); else if (nf?.emitente === c.cnpj && gravarDocumento(c, { ...nf, tratamentos: nf.issRetido ? ['ISS_RETIDO'] : [] }, 'NFS-e nacional')) n++; }
            else { const k = lerCancelamentoNfse(d.xml); if (k) cancelar(c, k); }
          }
          db.rodar('UPDATE clientes SET nsu_nfse = ? WHERE id = ?', ultimo, id);
        });
        if (ultimo === nsu) break; nsu = ultimo;
      }
      db.rodar('UPDATE clientes SET sinc_nfse_em = ? WHERE id = ?', agoraISO(), id); fechar(c, '', 'NFSE');
      if (n) db.evento(id, null, 'receita', `${n} nota(s) de serviço importada(s) do ambiente nacional`);
    } catch (e) { abrir(c, '', 'NFSE', 'Falha ao buscar as notas de serviço', e.message); }
    return n;
  }

  async function acompanharGuias(c) {
    const h = hoje(), abertas = db.todos("SELECT * FROM guias WHERE cliente_id = ? AND estado IN ('emitida','enviada')", c.id);
    for (const ano of new Set(abertas.filter((g) => g.tipo === 'DAS' && c.regime === 'SIMPLES' && diasEntre(h, g.vencimento) <= 3).map((g) => g.comp.slice(0, 4)))) {
      try { const s = await receita.situacaoPgdasd(c, ano); for (const g of abertas) if (g.tipo === 'DAS' && s[g.comp]?.pago) { pagar(g.id, 'Receita'); g.estado = 'paga'; } } catch (e) { if (!e.serpro) throw e; }
    }
    for (const g of abertas) {
      if (g.estado === 'paga') continue;
      const f = diasEntre(h, g.vencimento);
      if (f >= 0 && f <= 3 && diasEntre(g.emitida_em.slice(0, 10), h) >= 2) enfileirar(c, `lembrete:${g.id}`, msg.emailLembrete(c, g), g.id);
      if (h <= (g.pagar_ate || g.vencimento) || g.tipo === 'INSS') continue;
      if (c.regime !== 'SIMPLES') { abrir(c, g.comp, 'INADIMPLENTE', `${g.descricao} venceu sem baixa`, 'A Receita não informa o pagamento desta guia por aqui. Marque como paga ou gere outra com multa e juros.'); continue; }
      const vezes = db.um('SELECT COUNT(*) n FROM guias WHERE cliente_id = ? AND comp = ? AND tipo = ?', c.id, g.comp, g.tipo).n;
      if (vezes > 2) { abrir(c, g.comp, 'INADIMPLENTE', 'DAS em atraso depois de duas guias', `Fale com o cliente sobre o pagamento ou o parcelamento. Último valor: ${reais(g.valor)}.`, { gravidade: 'alta' }); continue; }
      try { gravarGuia(c, g.comp, 'DAS', g.descricao, await receita.das(c, g.comp)); } catch (e) { if (!e.serpro) throw e; abrir(c, g.comp, 'INADIMPLENTE', `${g.descricao} venceu sem baixa`, e.message); }
    }
  }
  function pagar(id, quem) { const g = db.um('SELECT * FROM guias WHERE id = ?', id); exigir(g, 'Guia não encontrada', 404); db.rodar("UPDATE guias SET estado = 'paga', paga_em = ? WHERE id = ?", agoraISO(), id); fechar({ id: g.cliente_id }, g.comp, 'INADIMPLENTE'); db.evento(g.cliente_id, g.comp, 'pagamento', `${g.descricao} paga (${quem})`); }

  /** INSS e IRRF da folha: a guia só existe depois do fechamento no eSocial e da DCTFWeb. */
  async function guiaDaFolha(c, comp) {
    const f = dados.folha(c, comp);
    if (!f || c.regime === 'MEI' || guiaAtual(c, comp, 'INSS') || hoje() < somarMeses(comp, 1) + '-08') return;
    try {
      const pdf = await receita.guiaDctfweb(c, comp), v = vencimento('DCTFWEB', comp);
      gravarGuia(c, comp, 'INSS', 'DARF da DCTFWeb (INSS e IRRF)', { pdf, total: f.guiaDctfweb, vencimento: v, pagarAte: v, numero: null, linha: null }); fechar(c, comp, 'DCTFWEB');
    } catch (e) { if (!e.serpro) throw e; abrir(c, comp, 'DCTFWEB', 'Fechar a folha no eSocial', `A guia de INSS e IRRF (estimada em ${reais(f.guiaDctfweb)}) só sai depois do fechamento da folha e da transmissão da DCTFWeb. Resposta: ${e.message}`, { gravidade: 'alta' }); }
  }
  async function vigiar(c) {
    const x = db.um('SELECT * FROM certificados WHERE cliente_id = ?', c.id);
    if (x) { const d = diasEntre(hoje(), x.valido_ate); if (d <= 30) abrir(c, '', 'CERTIFICADO', d < 0 ? 'Certificado digital vencido' : `Certificado digital vence em ${d} dia(s)`, `Validade: ${br(x.valido_ate)}. Envie o novo arquivo na ficha do cliente.`, { gravidade: d < 8 ? 'alta' : 'media' }); else fechar(c, '', 'CERTIFICADO'); }
    if (c.acesso_em && !c.acesso_erro && (!c.mensagens_em || diasEntre(c.mensagens_em.slice(0, 10), hoje()) >= 7)) {
      try { const n = await receita.novasMensagens(c); db.rodar('UPDATE clientes SET mensagens_em = ? WHERE id = ?', agoraISO(), c.id); if (n) abrir(c, '', 'MENSAGEM', 'Nova mensagem na Caixa Postal do e-CAC', 'Abra no e-CAC. A leitura conta como ciência e pode iniciar prazo de defesa.', { gravidade: 'alta' }); } catch (e) { if (!e.serpro) throw e; }
    }
  }
  async function despachar() {
    for (const e of db.todos("SELECT * FROM envios WHERE estado = 'pendente' AND (proxima IS NULL OR proxima <= ?) ORDER BY id LIMIT 200", agoraISO())) {
      const c = dados.cliente(e.cliente_id), g = e.guia_id && db.um('SELECT g.*, a.nome, a.mime, a.conteudo FROM guias g JOIN arquivos a ON a.id = g.arquivo_id WHERE g.id = ?', e.guia_id);
      if (g?.estado === 'substituida' || (e.chave.startsWith('lembrete') && g?.estado === 'paga')) { db.rodar('DELETE FROM envios WHERE id = ?', e.id); continue; }
      const feito = (estado) => { db.rodar('UPDATE envios SET estado = ?, enviado_em = ?, erro = NULL WHERE id = ?', estado, agoraISO(), e.id); if (g?.estado === 'emitida') db.rodar("UPDATE guias SET estado = 'enviada', enviada_em = ? WHERE id = ?", agoraISO(), g.id); db.evento(c.id, g?.comp || null, 'envio', `${estado === 'simulado' ? 'Envio simulado' : 'E-mail enviado'} para ${e.destino}: ${e.assunto}`); fechar(c, '', 'ENVIO'); };
      if (simulado || g?.origem === 'simulada') { feito('simulado'); continue; } // guia de teste nunca sai para um cliente de verdade
      if (!enviarEmail) { abrir(c, '', 'ENVIO', 'E-mail não configurado', 'Configure o servidor SMTP. Os envios ficam na fila.', { gravidade: 'alta' }); continue; }
      const anexos = g ? [{ nome: g.nome, mime: g.mime, conteudo: Buffer.from(g.conteudo) }] : [], m = g && db.um("SELECT * FROM arquivos WHERE cliente_id = ? AND comp = ? AND tipo = 'MEMORIA' ORDER BY id DESC LIMIT 1", c.id, g.comp);
      if (m) anexos.push({ nome: m.nome, mime: m.mime, conteudo: Buffer.from(m.conteudo) });
      try { await enviarEmail({ para: e.destino, assunto: e.assunto, texto: e.texto, html: msg.htmlDe(e.texto, { escritorio, url }), anexos }); feito('enviado'); }
      catch (x) {
        const t = e.tentativas + 1, fim = t >= 6;
        db.rodar('UPDATE envios SET tentativas = ?, erro = ?, estado = ?, proxima = ? WHERE id = ?', t, x.message.slice(0, 300), fim ? 'falhou' : 'pendente', new Date(Date.parse(agoraISO()) + 2 ** t * 5 * 60e3).toISOString(), e.id);
        if (fim) abrir(c, '', 'ENVIO', `Não foi possível entregar o e-mail a ${e.destino}`, `${e.assunto}. ${x.message}`, { gravidade: 'alta' });
      }
    }
  }

  // Um cliente nunca é processado por duas chamadas ao mesmo tempo, e só há uma fila de envio: sem guia nem e-mail em dobro.
  const filas = new Map();
  function emFila(chave, f) { const p = (filas.get(chave) || Promise.resolve()).then(f, f), q = p.catch(() => {}); filas.set(chave, q); q.then(() => { if (filas.get(chave) === q) filas.delete(chave); }); return p; }
  const enviarFila = () => emFila('envios', despachar);
  const cicloCliente = (id) => emFila(id, async () => {
    if (!dados.cliente(id)?.ativo) return;
    await api.notas.resolver(id); await sincronizarNfse(id); const c = dados.cliente(id); api.mensais.avisar(c);
    if (!c.acesso_erro?.startsWith(hoje())) for (const comp of intervalo(c.desde, compAnterior())) {
      const e = await processar(id, comp); await guiaDaFolha(dados.cliente(id), comp);
      if (c.regime === 'SIMPLES' && !['concluida', 'transmitida'].includes(e)) break; // o PGDAS-D exige a ordem dos meses
      if (dados.cliente(id).acesso_erro) break;
    }
    await acompanharGuias(dados.cliente(id)); await vigiar(dados.cliente(id));
  });
  let rodando = false;
  /** Uma volta completa. Roda várias vezes ao dia; um erro em um cliente não afeta os outros. */
  async function ciclo() {
    if (rodando) return { pulado: true };
    rodando = true; const r = { clientes: 0, erros: [] };
    try {
      for (const { id } of db.todos('SELECT id FROM clientes WHERE ativo = 1 ORDER BY id')) {
        try { await cicloCliente(id); r.clientes++; } catch (e) { r.erros.push({ id, erro: e.message }); console.error(`[ciclo] cliente ${id}:`, e); }
      }
      await enviarFila();
      db.gravarConfig('ultimo_ciclo', agoraISO());
    } finally { rodando = false; }
    return r;
  }

  // ---------- ações de pessoas ----------
  async function cadastrar({ cnpj, email = null, certificado = null, regime = null, desde = null, autonomo = null }, quem) {
    if (certificado) { exigir(!cnpj || limparCnpj(cnpj) === certificado.cnpj, 'O certificado é de outro CNPJ'); cnpj = certificado.cnpj; exigir(certificado.validoAte >= hoje(), 'O certificado está vencido'); }
    cnpj = limparCnpj(cnpj); exigir(cnpjValido(cnpj), 'CNPJ inválido'); exigir(!email || emailValido(email), 'E-mail inválido');
    exigir(!db.um('SELECT 1 FROM clientes WHERE cnpj = ?', cnpj), 'Este CNPJ já está cadastrado', 409);
    const k = await consultarCnpj(cnpj), doCadastro = regimeDoCadastro(k); exigir(!autonomo || ['MEI', 'SIMPLES'].includes(doCadastro), 'O cadastro público não mostra esta empresa como MEI nem no Simples Nacional. O modo autônomo atende só esses dois regimes.', 409);
    exigir(!autonomo || !k.situacao_cadastral || /^ativa$/i.test(k.situacao_cadastral), `A empresa não está ativa na Receita (${k.situacao_cadastral}). Regularize antes de cadastrar.`, 409); const s = sugerirPorCnae(k.cnae);
    const cfg = { anexo: s.anexo, tratamentos: s.tratamentos, presuncao: s.presuncao, mei: s.mei, caminhoneiro: s.caminhoneiro, nota: s.nota, emailCadastro: k.email, ...(autonomo ? { autonomo: true, termo: autonomo.termo } : {}) };
    return db.tx(() => {
      const id = Number(db.rodar(`INSERT INTO clientes (cnpj, razao, fantasia, uf, municipio, cod_ibge, cod_tom, inicio_atividade, cnae, cnae_descricao, cnaes, situacao_cadastral, regime, email, acesso, desde, config, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        cnpj, k.razao, k.fantasia || null, k.uf || null, k.municipio || null, k.cod_ibge || null, k.cod_tom || null, k.inicio_atividade || null, k.cnae, k.cnae_descricao || null, JSON.stringify(k.cnaes || []), k.situacao_cadastral || null, regime || doCadastro, email, certificado ? 'certificado' : 'procuracao', desde || compAnterior(), JSON.stringify(cfg), agoraISO()).lastInsertRowid);
      if (certificado) guardarCertificado(id, certificado, quem);
      if (autonomo) { db.rodar("UPDATE clientes SET modo = 'revisao' WHERE id = ?", id); db.rodar('INSERT INTO acessos_portal VALUES (?,?)', autonomo.usuario, id); }
      if (k.situacao_cadastral && !/^ativa$/i.test(k.situacao_cadastral)) abrir({ id }, '', 'CADASTRO', `Situação cadastral: ${k.situacao_cadastral}`, 'A empresa não está ativa na Receita. Regularize antes de declarar.', { gravidade: 'alta' });
      db.auditar(quem, 'cadastrar_cliente', id, { cnpj }); db.evento(id, null, 'cadastro', `Cliente cadastrado por ${quem}`);
      return id;
    });
  }
  function guardarCertificado(id, x, quem) {
    const c = dados.cliente(id); exigir(x.cnpj === c.cnpj, 'O certificado é de outro CNPJ'); exigir(x.validoAte >= hoje(), 'O certificado está vencido');
    db.rodar('INSERT INTO certificados VALUES (?,?,?,?,?,?) ON CONFLICT (cliente_id) DO UPDATE SET titular = excluded.titular, valido_ate = excluded.valido_ate, cofre = excluded.cofre, criado_em = excluded.criado_em', id, x.titular, x.cnpj, x.validoAte, cofre.fechar(JSON.stringify({ key: x.key, cert: x.cert }), `cert:${id}`), agoraISO());
    db.rodar("UPDATE clientes SET acesso = 'certificado', acesso_erro = NULL WHERE id = ?", id); fechar(c, '', 'CERTIFICADO'); fechar(c, '', 'ACESSO'); db.auditar(quem, 'guardar_certificado', id, { valido_ate: x.validoAte });
  }
  function aprovar(id, comp, total, quem) {
    const a = db.um('SELECT * FROM apuracoes WHERE cliente_id = ? AND comp = ?', id, comp); exigir(a?.estado === 'revisao' && a.resultado, 'Não há apuração aguardando aprovação', 409);
    const atual = a.total_oficial ?? a.total; exigir(total === atual, 'O valor mudou desde que a tela foi aberta. Confira de novo.', 409);
    db.rodar('UPDATE apuracoes SET aprovada_por = ?, aprovada_total = ? WHERE id = ?', quem, atual, a.id); db.auditar(quem, 'aprovar_apuracao', id, { comp, total: atual }); db.evento(id, comp, 'aprovacao', `Apuração de ${reais(atual)} aprovada por ${quem}`);
  }
  function reabrir(id, comp, quem) {
    const c = dados.cliente(id), a = db.um('SELECT * FROM apuracoes WHERE cliente_id = ? AND comp = ?', id, comp); exigir(a && c.regime !== 'MEI', 'Não há apuração para reabrir', 409); exigir(!['transmitindo', 'incerta'].includes(a.estado), 'Há uma transmissão sem resposta. Aguarde a consulta à Receita.', 409);
    const ret = c.regime === 'SIMPLES' && a.declaracao_id ? 1 : 0;
    db.tx(() => { db.rodar("UPDATE apuracoes SET estado = 'aberta', hash = NULL, aprovada_por = NULL, aprovada_total = NULL, retificar = ? WHERE id = ?", ret, a.id); if (c.regime !== 'SIMPLES') db.rodar("UPDATE guias SET estado = 'substituida' WHERE cliente_id = ? AND comp = ? AND tipo <> 'INSS' AND estado IN ('emitida','enviada')", id, comp); fechar(c, comp, 'SITUACAO', quem); db.auditar(quem, 'reabrir_apuracao', id, { comp, retificar: !!ret }); db.evento(id, comp, 'reabertura', `Competência reaberta por ${quem}${ret ? ' para retificação' : ''}`); });
  }
  const api = { dados, processar, ciclo, cicloCliente, cadastrar, guardarCertificado, aprovar, reabrir, confirmar, gravarDocumento, gravarAnterior, cancelar, aposMudanca, sincronizarNfse, despachar: enviarFila, enviarGuia, gravarGuia, enfileirar, pagar, fechar, abrir, arquivo, cofreDe, simulado, escritorio };
  api.notas = criarNotas({ db, motor: api, sefin: sefin || new SefinSimulada(db) });
  api.mensais = criarMensais({ db, motor: api });
  return api;
}
