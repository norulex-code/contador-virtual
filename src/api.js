// Regras de acesso e operações da API. Papéis: admin, contador, leitor (vê tudo, não altera) e cliente (só a própria empresa).
import { ErroHttp, exigir } from './nucleo/erro.js';
import { agoraISO, hoje, exigirComp, compAnterior, intervalo, somarMeses, ehComp } from './nucleo/datas.js';
import { limparCnpj, cnpjValido, cpfValido } from './nucleo/documento.js';
import { soma } from './nucleo/dinheiro.js';
import { ANEXOS as TODOS_ANEXOS, TRATAMENTOS as TRAT } from './fiscal/simples.js';
import { obrigacoesDoMes } from './fiscal/agenda.js';
import { PRESUNCAO } from './fiscal/presumido.js';
import { abrirPfx, cadeiaConfiavel } from './integracoes/certificado.js';
import { emailValido } from './integracoes/smtp.js';
import { resumoTomadores } from './automacao/tomadores.js';
import { exigirXml, lerNfe, lerNfse, lerCancelamentoNfe, lerCancelamentoNfse } from './integracoes/xml.js';
import { servicosEmitiveis } from './fiscal/servicos.js';
import { pendenciaDoDono, RESOLVE_DONO } from './automacao/mensagens.js';
import { sha, aleatorio } from './auth/google.js';

// O Anexo V é resultado do Fator R, não escolha: o PGDAS-D só tem a atividade "sujeita ao Fator R".
const ANEXOS = TODOS_ANEXOS.filter((a) => a !== 'V'), TRATAMENTOS = Object.keys(TRAT);
const EQUIPE = ['admin', 'contador'], VER = ['admin', 'contador', 'leitor'], TODOS = [...VER, 'cliente'];
const dataOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const cent = (v, n = 'Valor') => { exigir(Number.isSafeInteger(v) && v >= 0 && v <= 1e14, `${n} inválido: envie centavos inteiros`); return v; };
const texto = (v, n, max = 200) => { exigir(typeof v === 'string' && v.trim() && v.length <= max, `${n} inválido`); return v.trim(); };
const b64 = (v, n) => { exigir(typeof v === 'string' && v.length < 8e6 && /^[A-Za-z0-9+/=\r\n]+$/.test(v), `${n} inválido`); return Buffer.from(v, 'base64'); };
const FECHADOS = ['transmitindo', 'incerta', 'transmitida', 'concluida'];

export function criarApi({ db, motor, contas, receita, status, consultar, raizes = null, emSegundoPlano = (p) => p.catch((e) => console.error('[processamento]', e)) }) {
  const { dados } = motor, rotas = [];
  const r = (metodo, caminho, papeis, f) => rotas.push({ metodo, re: new RegExp('^/api' + caminho.replace(/:(\w+)/g, '(?<$1>[\\w-]+)') + '$'), papeis, f });
  const cliente = (u, id) => { const c = dados.cliente(Number(id)); exigir(c && (u.papel !== 'cliente' || db.um('SELECT 1 FROM acessos_portal WHERE usuario_id = ? AND cliente_id = ?', u.id, c.id)), 'Cliente não encontrado', 404); return c; };
  // Modo autônomo (MEI e Simples): o dono confere, completa os dados e autoriza os envios da própria empresa.
  const GERE = [...EQUIPE, 'cliente'], autonoma = (c) => !!c.config.autonomo && ['MEI', 'SIMPLES'].includes(c.regime);
  const gerir = (u, id) => { const c = cliente(u, id); exigir(u.papel !== 'cliente' || autonoma(c), 'Esta ação é feita pelo escritório', 403); return c; };
  const TERMO = '2026-12', termo = (u) => ({ versao: TERMO, em: agoraISO(), quem: u.email });
  const jaProcessar = (id) => emSegundoPlano((async () => { await motor.cicloCliente(id); await motor.despachar(); })());
  const aberto = (c, comp) => { exigirComp(comp); exigir(comp >= c.desde, 'Competência anterior ao início do acompanhamento: use o histórico'); exigir(comp <= hoje().slice(0, 7), 'Competência futura'); const a = db.um('SELECT estado FROM apuracoes WHERE cliente_id = ? AND comp = ?', c.id, comp); exigir(c.regime === 'MEI' || !a || !FECHADOS.includes(a.estado), 'Esta competência já foi declarada. Reabra o mês para corrigir.', 409); };

  // IRPJ e CSLL são trimestrais: aceita lançamentos desde o começo do trimestre em que o acompanhamento iniciou.
  const abertoTri = (c, comp) => { exigirComp(comp); const m = Number(c.desde.slice(5)), ini = somarMeses(c.desde, -((m - 1) % 3)); if (comp >= ini && comp < c.desde) return; aberto(c, comp); };

  // ---------- visão geral ----------
  /** Com uma só empresa ativa, a equipe vê as telas dela direto, sem lista de clientes. */
  const unica = () => { const l = db.todos('SELECT id, cnae FROM clientes WHERE ativo = 1 LIMIT 2'); return l.length === 1 ? l[0] : null; };
  r('GET', '/eu', TODOS, ({ u }) => ({ ...u, unica: u.papel === 'cliente' ? null : unica(), simulado: motor.simulado, escritorio: motor.escritorio, hoje: hoje(), clientes: u.papel === 'cliente' ? db.todos('SELECT c.id, c.razao FROM clientes c JOIN acessos_portal a ON a.cliente_id = c.id WHERE a.usuario_id = ? AND c.ativo = 1', u.id) : undefined }));
  r('GET', '/painel', VER, () => {
    const comp = compAnterior(), g = db.todos("SELECT g.*, c.razao FROM guias g JOIN clientes c ON c.id = g.cliente_id WHERE g.estado <> 'substituida' AND c.ativo = 1");
    const est = Object.fromEntries(db.todos('SELECT COALESCE(a.estado, \'aberta\') e, COUNT(*) n FROM clientes c LEFT JOIN apuracoes a ON a.cliente_id = c.id AND a.comp = ? WHERE c.ativo = 1 AND c.desde <= ? GROUP BY 1', comp, comp).map((x) => [x.e, x.n]));
    const abertas = g.filter((x) => x.estado !== 'paga');
    return { comp, clientes: soma(Object.values(est)), concluidas: est.concluida || 0, estados: est, aprovar: db.um("SELECT COUNT(*) n FROM excecoes WHERE resolvida_em IS NULL AND codigo = 'APROVACAO'").n, excecoes: db.um('SELECT COUNT(*) n FROM excecoes WHERE resolvida_em IS NULL').n,
      aReceber: soma(abertas.map((x) => x.valor)), vencidas: abertas.filter((x) => (x.pagar_ate || x.vencimento) < hoje()).length, proximas: abertas.filter((x) => (x.pagar_ate || x.vencimento) >= hoje()).sort((a, b) => a.vencimento.localeCompare(b.vencimento)).slice(0, 8),
      meses: intervalo(somarMeses(comp, -5), comp).map((m) => ({ comp: m, valor: soma(g.filter((x) => x.comp === m).map((x) => x.valor)) })), eventos: db.todos('SELECT e.*, c.razao FROM eventos e LEFT JOIN clientes c ON c.id = e.cliente_id ORDER BY e.id DESC LIMIT 12'), ciclo: db.config('ultimo_ciclo') };
  });
  r('GET', '/excecoes', VER, () => db.todos(`SELECT e.*, c.razao, c.cnpj, a.total, a.total_oficial FROM excecoes e JOIN clientes c ON c.id = e.cliente_id LEFT JOIN apuracoes a ON a.cliente_id = e.cliente_id AND a.comp = e.comp WHERE e.resolvida_em IS NULL AND c.ativo = 1 ORDER BY e.aprovavel DESC, CASE e.gravidade WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END, e.id`));
  r('POST', '/excecoes/:id/resolver', GERE, ({ u, p }) => { const e = db.um('SELECT * FROM excecoes WHERE id = ? AND resolvida_em IS NULL', Number(p.id)); exigir(e, 'Pendência não encontrada', 404); gerir(u, e.cliente_id); exigir(u.papel !== 'cliente' || RESOLVE_DONO.includes(e.codigo), 'Esta pendência se resolve com os dados pedidos', 403); exigir(!e.aprovavel, 'Use a aprovação da apuração'); motor.fechar({ id: e.cliente_id }, e.comp, e.codigo, u.email); db.auditar(u.email, 'resolver_pendencia', e.cliente_id, { codigo: e.codigo, comp: e.comp }); return { ok: true }; });
  r('GET', '/guias', TODOS, ({ u, q }) => db.todos(`SELECT g.id, g.cliente_id, g.comp, g.tipo, g.descricao, g.valor, g.multa, g.juros, g.vencimento, g.pagar_ate, g.linha, g.origem, g.estado, g.arquivo_id, g.enviada_em, g.paga_em, c.razao FROM guias g JOIN clientes c ON c.id = g.cliente_id WHERE g.estado <> 'substituida' AND (? <> 'cliente' OR c.id IN (SELECT cliente_id FROM acessos_portal WHERE usuario_id = ?)) AND (? = '' OR g.comp = ?) ORDER BY g.vencimento DESC, g.id DESC LIMIT 1000`, u.papel, u.id, q.comp || '', q.comp || ''));
  /** `feito`: true ou false para o que a plataforma faz; null para o que é feito fora dela ou anterior ao acompanhamento. */
  r('GET', '/agenda', VER, ({ q }) => {
    const mes = exigirComp(q.mes || hoje().slice(0, 7)), ref = somarMeses(mes, -1);
    return db.todos('SELECT id FROM clientes WHERE ativo = 1').flatMap(({ id }) => {
      const c = dados.cliente(id), pronto = (o) => !!(o.guia ? db.um("SELECT 1 FROM guias WHERE cliente_id = ? AND comp = ? AND tipo = ? AND estado <> 'substituida'", id, o.ref, o.guia) : db.um("SELECT 1 FROM apuracoes WHERE cliente_id = ? AND comp = ? AND estado = 'concluida'", id, o.ref));
      return obrigacoesDoMes({ ...c, temFolha: dados.temFolha(c, ref), temEmpregado: dados.temEmpregado(c, ref) }, mes).filter((o) => !ehComp(o.ref) || o.ref >= c.inicio_atividade?.slice(0, 7)).map((o) => ({ ...o, cliente_id: id, razao: c.razao, feito: o.auto && ehComp(o.ref) && o.ref >= c.desde ? pronto(o) : null }));
    }).sort((a, b) => a.prazo.localeCompare(b.prazo));
  });
  r('POST', '/ciclo', EQUIPE, ({ u }) => { db.auditar(u.email, 'executar_ciclo'); emSegundoPlano(motor.ciclo()); return { ok: true }; });
  r('GET', '/integracoes', VER, () => ({ ...status(), ciclo: db.config('ultimo_ciclo'), fila: db.um("SELECT COUNT(*) n FROM envios WHERE estado = 'pendente'").n, falhas: db.um("SELECT COUNT(*) n FROM envios WHERE estado = 'falhou'").n }));

  // ---------- clientes ----------
  r('GET', '/clientes', VER, () => db.todos(`SELECT c.id, c.cnpj, c.razao, c.municipio, c.uf, c.regime, c.modo, c.ativo, c.acesso, c.acesso_em, c.acesso_erro, c.email, a.estado, (SELECT COUNT(*) FROM excecoes e WHERE e.cliente_id = c.id AND e.resolvida_em IS NULL) pendencias, (SELECT COALESCE(SUM(valor), 0) FROM guias g WHERE g.cliente_id = c.id AND g.comp = ? AND g.estado <> 'substituida') guias FROM clientes c LEFT JOIN apuracoes a ON a.cliente_id = c.id AND a.comp = ? ORDER BY c.ativo DESC, c.razao`, compAnterior(), compAnterior()));
  r('POST', '/clientes', EQUIPE, async ({ u, b }) => {
    const cert = b.pfx ? abrirPfx(b64(b.pfx, 'Certificado'), b.senha) : null, email = b.email ? String(b.email).trim().toLowerCase() : null;
    const id = await motor.cadastrar({ cnpj: b.cnpj, email, certificado: cert }, u.email);
    if (email) portal(id, email, u.email);
    jaProcessar(id); return { id };
  });
  /** O dono cadastra a própria empresa. Fora da simulação, a prova de que a empresa é dele é o certificado e-CNPJ. */
  r('POST', '/minha-empresa', ['cliente'], async ({ u, b }) => {
    exigir(b.aceito === true, 'Leia e aceite as condições'); exigir(db.um('SELECT COUNT(*) n FROM acessos_portal WHERE usuario_id = ?', u.id).n < 10, 'Limite de empresas atingido', 409);
    const cert = b.pfx ? abrirPfx(b64(b.pfx, 'Certificado'), b.senha) : null; exigir(cert || motor.simulado, 'Envie o certificado digital da empresa: ele prova que ela é sua');
    if (!motor.simulado) { exigir(raizes, 'O cadastro pelo dono ainda não foi liberado neste servidor', 409); exigir(cadeiaConfiavel(cert.cert, raizes), 'Este certificado não foi reconhecido como emitido pela ICP-Brasil'); } const email = b.email ? String(b.email).trim().toLowerCase() : u.email;
    const id = await motor.cadastrar({ cnpj: b.cnpj, email, certificado: cert, autonomo: { usuario: u.id, termo: termo(u) } }, u.email); db.auditar(u.email, 'aceitar_termo', id, { versao: TERMO }); jaProcessar(id); return { id };
  });
  function portal(id, email, quem) {
    exigir(emailValido(email), 'E-mail inválido'); const x = db.um('SELECT * FROM usuarios WHERE email = ?', email); exigir(!x || x.papel === 'cliente', 'Este e-mail é de alguém da equipe, que já vê todos os clientes', 409);
    db.tx(() => { const uid = x?.id ?? contas.criar({ email, papel: 'cliente' }, quem); db.rodar('INSERT OR IGNORE INTO acessos_portal VALUES (?,?)', uid, id); db.auditar(quem, 'liberar_portal', id, { email }); });
  }
  r('GET', '/clientes/:id', TODOS, ({ u, p }) => {
    const c = cliente(u, p.id), eu = u.papel === 'cliente', x = db.um('SELECT titular, valido_ate FROM certificados WHERE cliente_id = ?', c.id), fim = hoje().slice(0, 7);
    const meses = intervalo(c.desde, fim).reverse().slice(0, 24).map((comp) => { const m = dados.mes(c.id, comp), a = db.um('SELECT estado, total, total_oficial, declaracao_id, resultado, aprovada_por FROM apuracoes WHERE cliente_id = ? AND comp = ?', c.id, comp), g = dados.documentos(c, comp); return { comp, confirmada: !!m?.confirmada, por: m?.confirmada_por, folha: m?.folha ?? null, receita: soma(g.map((y) => y.valor)), grupos: g, estado: a?.estado || 'aberta', total: a?.total_oficial ?? a?.total ?? null, nosso: a?.total ?? null, oficial: a?.total_oficial ?? null, declaracao: a?.declaracao_id, folhaUsada: dados.fechado(c, comp)?.folha ?? null, resultado: a?.resultado && (!eu || autonoma(c)) ? JSON.parse(a.resultado) : null, aprovada_por: a?.aprovada_por }; });
    const base = { id: c.id, cnpj: c.cnpj, razao: c.razao, municipio: c.municipio, uf: c.uf, regime: c.regime, email: c.email, desde: c.desde, meses, guias: db.todos("SELECT id, comp, tipo, descricao, valor, multa, juros, vencimento, pagar_ate, linha, origem, estado, arquivo_id, enviada_em, paga_em FROM guias WHERE cliente_id = ? AND estado <> 'substituida' ORDER BY vencimento DESC, id DESC", c.id), arquivos: db.todos('SELECT id, comp, tipo, nome, criado_em FROM arquivos WHERE cliente_id = ? ORDER BY id DESC LIMIT 200', c.id) };
    const hist = c.inicio_atividade ? intervalo([somarMeses(c.desde, -13), `${Number(c.desde.slice(0, 4)) - 1}-01`].sort()[0], somarMeses(c.desde, -1)).filter((m) => m >= c.inicio_atividade.slice(0, 7)) : [], historico = hist.map((m) => ({ comp: m, ...dados.fechado(c, m) })), faltando = dados.mesesFaltando(c, compAnterior() < c.desde ? c.desde : compAnterior());
    if (eu) {
      const d = { ...base, autonomo: autonoma(c), aConfirmar: meses.filter((m) => m.comp < fim && !m.confirmada && c.regime !== 'MEI').map((m) => m.comp) }; if (!d.autonomo) return d;
      return { ...d, historico, faltando, certificado: x, cnae: c.cnae, cnae_descricao: c.cnae_descricao, inicio_atividade: c.inicio_atividade, modo: c.modo, classificacao_ok: c.classificacao_ok, termo: !!c.config.termo, config: Object.fromEntries(['anexo', 'tratamentos', 'mei', 'caminhoneiro', 'semFolha', 'ibsCbsFora', 'fonteCompleta', 'nota'].map((k) => [k, c.config[k]])), folha: null,
        pendencias: db.todos('SELECT * FROM excecoes WHERE cliente_id = ? AND resolvida_em IS NULL ORDER BY aprovavel DESC, comp, id', c.id).map(pendenciaDoDono) };
    }
    return { ...base, ...Object.fromEntries(['fantasia', 'inicio_atividade', 'cnae', 'cnae_descricao', 'cnaes', 'situacao_cadastral', 'ativo', 'modo', 'classificacao_ok', 'primeira_ok', 'acesso', 'acesso_em', 'acesso_erro', 'config', 'sinc_nfse_em'].map((k) => [k, c[k]])), certificado: x, historico, faltando,
      excecoes: db.todos('SELECT * FROM excecoes WHERE cliente_id = ? AND resolvida_em IS NULL ORDER BY aprovavel DESC, id', c.id), eventos: db.todos('SELECT * FROM eventos WHERE cliente_id = ? ORDER BY id DESC LIMIT 60', c.id), envios: db.todos('SELECT id, destino, assunto, estado, erro, criado_em, enviado_em FROM envios WHERE cliente_id = ? ORDER BY id DESC LIMIT 40', c.id),
      pessoas: db.todos('SELECT * FROM pessoas WHERE cliente_id = ? ORDER BY ate IS NOT NULL, nome', c.id), folha: dados.folha(c, compAnterior()), lancamentos: db.todos('SELECT * FROM lancamentos WHERE cliente_id = ? ORDER BY comp DESC, id DESC LIMIT 200', c.id), tokens: db.todos('SELECT substr(id_hash,1,12) id, nome, criado_em, usado_em FROM tokens_api WHERE cliente_id = ?', c.id), acessos: db.todos('SELECT u.id, u.email, u.vinculado_em FROM acessos_portal a JOIN usuarios u ON u.id = a.usuario_id WHERE a.cliente_id = ?', c.id) };
  });
  const DO_DONO = ['email', 'modo', 'config', 'classificacao_ok', 'tentarAcesso', 'inicio_atividade'], CONFIG_DONO = ['anexo', 'tratamentos', 'mei', 'caminhoneiro', 'semFolha', 'ibsCbsFora', 'fonteCompleta'];
  r('PATCH', '/clientes/:id', GERE, ({ u, p, b }) => {
    if (u.papel === 'cliente') { gerir(u, p.id); exigir(Object.keys(b).every((k) => DO_DONO.includes(k)) && Object.keys(b.config || {}).every((k) => CONFIG_DONO.includes(k)), 'Este dado só o escritório altera', 403); }
    const c = cliente(u, p.id), s = {}, cfg = { ...c.config }, um = (k, l) => { exigir(l.includes(b[k]), `${k} inválido`); s[k] = b[k]; };
    if (b.email !== undefined) { exigir(emailValido(b.email), 'E-mail inválido'); s.email = b.email.trim().toLowerCase(); }
    if (b.regime !== undefined) um('regime', ['MEI', 'SIMPLES', 'PRESUMIDO', 'REAL']);
    if (b.modo !== undefined) um('modo', ['automatico', 'revisao']);
    if (b.acesso !== undefined) { um('acesso', ['procuracao', 'certificado']); exigir(b.acesso !== 'certificado' || db.um('SELECT 1 FROM certificados WHERE cliente_id = ?', c.id), 'Envie primeiro o certificado'); s.acesso_erro = null; }
    if (b.tentarAcesso) s.acesso_erro = null;
    if (b.ativo !== undefined) s.ativo = b.ativo ? 1 : 0;
    if (b.inicio_atividade !== undefined) { exigir(dataOk(b.inicio_atividade) && b.inicio_atividade <= hoje(), 'Data inválida'); s.inicio_atividade = b.inicio_atividade; }
    if (b.desde !== undefined) { exigirComp(b.desde); exigir(!db.um("SELECT 1 FROM apuracoes WHERE cliente_id = ? AND estado IN ('transmitindo','incerta','transmitida','concluida')", c.id), 'Já existe apuração entregue', 409); s.desde = b.desde; }
    const k = b.config || {};
    if (k.anexo !== undefined) { exigir(ANEXOS.includes(k.anexo), 'Anexo inválido'); cfg.anexo = k.anexo; }
    if (k.tratamentos !== undefined) { exigir(Array.isArray(k.tratamentos) && k.tratamentos.every((t) => TRATAMENTOS.includes(t)), 'Tratamento inválido'); cfg.tratamentos = k.tratamentos; }
    if (k.presuncao !== undefined) { exigir(Object.keys(PRESUNCAO).includes(k.presuncao), 'Presunção inválida'); cfg.presuncao = k.presuncao; }
    if (k.mei !== undefined) { exigir(['COMERCIO', 'SERVICO', 'AMBOS'].includes(k.mei), 'Atividade inválida'); cfg.mei = k.mei; }
    for (const n of ['caminhoneiro', 'semFolha', 'ibsCbsFora', 'fonteCompleta']) if (k[n] !== undefined) cfg[n] = !!k[n];
    for (const [n, max] of [['issAliquota', 5], ['rat', 6], ['terceiros', 10]]) if (k[n] !== undefined) { exigir(typeof k[n] === 'number' && k[n] >= 0 && k[n] <= max, `${n} inválido`); cfg[n] = k[n]; }
    for (const n of ['prejuizo', 'baseNegativa']) if (k[n] !== undefined) cfg[n] = cent(k[n], n);
    if (k.autonomo !== undefined) { exigir(!k.autonomo || ['MEI', 'SIMPLES'].includes(s.regime || c.regime), 'O modo autônomo atende só MEI e Simples Nacional'); cfg.autonomo = !!k.autonomo; }
    exigir(!cfg.fonteCompleta || db.um('SELECT 1 FROM certificados WHERE cliente_id = ?', c.id), 'Dispensar a confirmação exige o certificado do cliente, para buscar as notas de serviço');
    if (b.classificacao_ok !== undefined) s.classificacao_ok = b.classificacao_ok ? 1 : 0;
    s.config = JSON.stringify(cfg);
    db.tx(() => { db.rodar(`UPDATE clientes SET ${Object.keys(s).map((x) => x + ' = ?').join(', ')} WHERE id = ?`, ...Object.values(s), c.id); if (s.acesso_erro === null) motor.fechar(c, '', 'ACESSO'); db.auditar(u.email, 'alterar_cliente', c.id, b); });
    jaProcessar(c.id); return { ok: true };
  });
  r('POST', '/clientes/:id/certificado', [...EQUIPE, 'cliente'], ({ u, p, b }) => { const c = cliente(u, p.id), x = abrirPfx(b64(b.pfx, 'Certificado'), b.senha); motor.guardarCertificado(c.id, x, u.email); jaProcessar(c.id); return { titular: x.titular, valido_ate: x.validoAte }; });
  r('DELETE', '/clientes/:id/certificado', EQUIPE, ({ u, p }) => { const c = cliente(u, p.id); db.tx(() => { db.rodar('DELETE FROM certificados WHERE cliente_id = ?', c.id); db.rodar("UPDATE clientes SET acesso = 'procuracao', config = json_remove(config, '$.fonteCompleta') WHERE id = ?", c.id); motor.fechar(c, '', 'CERTIFICADO'); db.auditar(u.email, 'apagar_certificado', c.id); }); return { ok: true }; });
  r('POST', '/clientes/:id/portal', EQUIPE, ({ u, p, b }) => { const c = cliente(u, p.id); portal(c.id, String(b.email || '').trim().toLowerCase(), u.email); return { ok: true }; });
  r('DELETE', '/clientes/:id/portal/:uid', EQUIPE, ({ u, p }) => { const c = cliente(u, p.id); db.rodar('DELETE FROM acessos_portal WHERE cliente_id = ? AND usuario_id = ?', c.id, Number(p.uid)); db.auditar(u.email, 'retirar_portal', c.id, { usuario: Number(p.uid) }); return { ok: true }; });

  // ---------- faturamento ----------
  /** Informa a receita sem nota importada (substitui o que foi informado antes) e confirma o mês. */
  r('POST', '/clientes/:id/receita', [...EQUIPE, 'cliente'], ({ u, p, b }) => {
    const c = cliente(u, p.id), eq = u.papel !== 'cliente' || autonoma(c); aberto(c, b.comp); exigir(b.comp < hoje().slice(0, 7), 'Confirme o faturamento depois que o mês terminar');
    const linhas = Array.isArray(b.linhas) ? b.linhas : []; exigir(linhas.length <= 20, 'Linhas demais');
    const limpas = linhas.filter((l) => l.valor).map((l) => { cent(l.valor); exigir(['interno', 'externo'].includes(l.mercado || 'interno'), 'Mercado inválido'); if (eq && l.anexo) exigir(ANEXOS.includes(l.anexo), 'Anexo inválido'); if (eq && l.tratamentos) exigir(l.tratamentos.every((t) => TRATAMENTOS.includes(t)), 'Tratamento inválido'); return { valor: l.valor, mercado: l.mercado || 'interno', anexo: eq ? l.anexo || null : null, tratamentos: eq ? l.tratamentos || [] : [] }; });
    db.tx(() => {
      db.rodar("DELETE FROM documentos WHERE cliente_id = ? AND comp = ? AND tipo = 'INFORMADA' AND origem = 'informada'", c.id, b.comp);
      limpas.forEach((l, i) => motor.gravarDocumento(c, { ...l, tipo: 'INFORMADA', chave: `informada:${b.comp}:${i}`, comp: b.comp, descricao: 'Receita informada' }, 'informada'));
      motor.confirmar(c, b.comp, u.email); if (b.folha !== undefined && b.folha !== null) db.rodar('UPDATE competencias SET folha = ? WHERE cliente_id = ? AND comp = ?', cent(b.folha, 'Folha'), c.id, b.comp);
      db.auditar(u.email, 'confirmar_faturamento', c.id, { comp: b.comp, linhas: limpas });
    });
    jaProcessar(c.id); return { ok: true };
  });
  /** Folha de um mês (salários, encargos e pró-labore), para o Fator R. Só afeta os meses seguintes, por isso vale até para mês já declarado. */
  r('POST', '/clientes/:id/folha', GERE, ({ u, p, b }) => {
    const c = gerir(u, p.id); exigirComp(b.comp); exigir(b.comp <= hoje().slice(0, 7), 'Competência futura'); cent(b.valor, 'Folha');
    db.tx(() => { db.rodar('INSERT INTO competencias (cliente_id, comp, folha) VALUES (?,?,?) ON CONFLICT (cliente_id, comp) DO UPDATE SET folha = excluded.folha', c.id, b.comp, b.valor); db.auditar(u.email, 'informar_folha', c.id, { comp: b.comp, valor: b.valor }); });
    jaProcessar(c.id); return { ok: true };
  });
  r('POST', '/clientes/:id/historico', GERE, ({ u, p, b }) => {
    const c = gerir(u, p.id); exigir(Array.isArray(b.meses) && b.meses.length <= 60, 'Histórico inválido');
    db.tx(() => { for (const m of b.meses) { exigirComp(m.comp); exigir(m.comp < c.desde, `${m.comp}: use a confirmação de faturamento`); db.rodar('INSERT INTO competencias (cliente_id, comp, interno, externo, folha, confirmada, confirmada_por, confirmada_em) VALUES (?,?,?,?,?,1,?,?) ON CONFLICT (cliente_id, comp) DO UPDATE SET interno = excluded.interno, externo = excluded.externo, folha = excluded.folha, confirmada_por = excluded.confirmada_por, confirmada_em = excluded.confirmada_em', c.id, m.comp, cent(m.interno, m.comp), cent(m.externo || 0, m.comp), m.folha == null ? null : cent(m.folha, 'Folha'), u.email, agoraISO()); } db.auditar(u.email, 'gravar_historico', c.id, { meses: b.meses.length }); });
    jaProcessar(c.id); return { ok: true };
  });
  r('POST', '/clientes/:id/xml', [...EQUIPE, 'cliente'], ({ u, p, b }) => {
    const c = cliente(u, p.id), res = { importadas: 0, anteriores: 0, repetidas: 0, canceladas: 0, recusadas: [] }; exigir(Array.isArray(b.arquivos) && b.arquivos.length && b.arquivos.length <= 500, 'Envie de 1 a 500 arquivos XML');
    const comps = new Set();
    for (const a of b.arquivos) {
      const nome = String(a.nome || 'arquivo').slice(0, 80), nao = (m) => res.recusadas.push({ nome, motivo: m });
      try {
        const x = exigirXml(a.xml), can = lerCancelamentoNfe(x) || lerCancelamentoNfse(x);
        if (can) { let k = 0; for (const s of ['', '-ST']) k += motor.cancelar(c, can + s) ? 1 : 0; k ? res.canceladas++ : nao('a nota cancelada não está importada'); continue; }
        const n = lerNfe(x), docs = [];
        if (n) {
          if (n.emitente !== c.cnpj) { nao('emitida por outro CNPJ'); continue; } if (!n.chave || !ehComp(n.comp)) { nao('nota sem chave ou data'); continue; }
          if (!n.autorizada || !n.producao) { nao('nota sem autorização de uso em produção'); continue; } if (!n.saida || n.finalidade !== '1') { nao('não é nota de venda: trate devolução ou complemento com o contador'); continue; }
          const d = { ...n, mercado: n.exterior ? 'externo' : 'interno', descricao: `${n.tipo} ${n.numero}` };
          if (n.normal) docs.push({ ...d, valor: n.normal, anexo: ['I', 'II'].includes(c.config.anexo) ? null : 'I' }); if (n.st) docs.push({ ...d, chave: n.chave + '-ST', valor: n.st, anexo: ['I', 'II'].includes(c.config.anexo) ? c.config.anexo : 'I', tratamentos: ['ICMS_ST'] });
          if (!docs.length) { nao('sem itens de venda'); continue; }
        } else { const s = lerNfse(x); if (!s?.chave || !ehComp(s.comp)) { nao('formato não reconhecido'); continue; } if (s.emitente !== c.cnpj) { nao('emitida por outro CNPJ'); continue; } docs.push({ ...s, anexo: ['I', 'II'].includes(c.config.anexo) && c.regime === 'SIMPLES' ? 'III' : null, tratamentos: s.issRetido ? ['ISS_RETIDO'] : [] }); }
        if (docs[0].comp < c.desde) { motor.gravarAnterior(c, { ...docs[0], chave: (n || docs[0]).chave, valor: docs.reduce((t, d) => t + d.valor, 0) }) ? res.anteriores++ : res.repetidas++; continue; }
        const g = docs.map((d) => motor.gravarDocumento(c, d, 'xml')); g.some(Boolean) ? (res.importadas++, comps.add(docs[0].comp)) : res.repetidas++;
      } catch (e) { nao(e.message); }
    }
    db.auditar(u.email, 'importar_xml', c.id, { ...res, recusadas: res.recusadas.length }); jaProcessar(c.id); return { ...res, competencias: [...comps].sort() };
  });

  // ---------- resumo por cliente (tomador) ----------
  r('GET', '/clientes/:id/tomadores', TODOS, ({ u, p, q }) => resumoTomadores(db, cliente(u, p.id), q.ano));
  /** Nota antiga sem XML, digitada. Só antes do acompanhamento: daí em diante, a nota digitada mudaria o imposto. */
  r('POST', '/clientes/:id/anteriores', GERE, ({ u, p, b }) => {
    const c = gerir(u, p.id), doc = String(b.doc || '').toUpperCase().replace(/[^0-9A-Z]/g, ''), numero = texto(b.numero, 'Número', 20).trim(), nome = texto(b.nome, 'Nome do cliente', 150).trim();
    exigir(dataOk(b.data), 'Data inválida'); const comp = b.data.slice(0, 7); exigir(comp < c.desde, `Notas a partir de ${c.desde.split('-').reverse().join('/')} entram pelo XML`); exigir(!doc || cnpjValido(doc) || cpfValido(doc), 'CNPJ ou CPF do cliente inválido'); cent(b.valor); exigir(b.valor > 0, 'Informe o valor da nota');
    exigir(!db.um('SELECT 1 FROM notas_anteriores WHERE cliente_id = ? AND numero = ? AND substr(comp, 1, 4) = ? AND cancelado = 0', c.id, numero, comp.slice(0, 4)), `A nota ${numero} de ${comp.slice(0, 4)} já está no resumo`, 409);
    db.tx(() => { motor.gravarAnterior(c, { chave: `manual:${aleatorio()}`, comp, numero, data: b.data, tomador: nome, tomador_doc: doc || null, descricao: String(b.descricao || '').slice(0, 300), valor: b.valor }, true); db.auditar(u.email, 'incluir_nota_anterior', c.id, { numero, comp, valor: b.valor }); }); return { ok: true };
  });
  r('DELETE', '/clientes/:id/anteriores/:nid', GERE, ({ u, p }) => { const c = gerir(u, p.id), n = db.um('SELECT * FROM notas_anteriores WHERE id = ? AND cliente_id = ? AND manual = 1', Number(p.nid), c.id); exigir(n, 'Nota não encontrada', 404); db.tx(() => { db.rodar('DELETE FROM notas_anteriores WHERE id = ?', n.id); db.auditar(u.email, 'retirar_nota_anterior', c.id, { numero: n.numero, comp: n.comp, valor: n.valor }); }); return { ok: true }; });

  // ---------- notas de serviço ----------
  const EMITE = [...EQUIPE, 'cliente'], nota = (u, id) => { const n = motor.notas.nota(Number(id)); exigir(n, 'Nota não encontrada', 404); return { n, c: cliente(u, n.cliente_id) }; };
  r('GET', '/servicos', TODOS, () => servicosEmitiveis.map((s) => [s.codigo, s.descricao, s.incidencia]));
  r('GET', '/clientes/:id/notas', TODOS, ({ u, p }) => motor.notas.listar(cliente(u, p.id)));
  r('POST', '/clientes/:id/notas', EMITE, ({ u, p, b }) => motor.notas.emitir(cliente(u, p.id), b, u.email));
  r('GET', '/clientes/:id/tomador/:doc', EMITE, async ({ u, p }) => { cliente(u, p.id); const d = limparCnpj(p.doc); exigir(cnpjValido(d), 'CNPJ inválido'); const k = await consultar(d); return { doc: d, nome: k.razao, municipio: k.municipio, uf: k.uf, endereco: k.endereco || null }; });
  r('GET', '/clientes/:id/mensais', TODOS, ({ u, p, q }) => motor.mensais.listar(cliente(u, p.id), exigirComp(q.comp || hoje().slice(0, 7))));
  const aposMensal = (c, x) => { motor.mensais.avisar(c); return x; };
  r('POST', '/clientes/:id/mensais', EMITE, ({ u, p, b }) => { const c = cliente(u, p.id); return aposMensal(c, motor.mensais.salvar(c, b, u.email)); });
  r('PATCH', '/clientes/:id/mensais/:mid', EMITE, ({ u, p, b }) => { const c = cliente(u, p.id); exigir(Object.keys(b).every((k) => ['valor', 'descricao', 'dia', 'email', 'issRetido', 'aliquota'].includes(k)), 'Este dado não pode ser alterado'); return aposMensal(c, motor.mensais.salvar(c, b, u.email, Number(p.mid))); });
  r('DELETE', '/clientes/:id/mensais/:mid', EMITE, ({ u, p }) => motor.mensais.encerrar(cliente(u, p.id), p.mid, u.email));
  r('POST', '/clientes/:id/mensais/emitir', EMITE, ({ u, p, b }) => { exigirComp(b.comp); return motor.mensais.emitir(cliente(u, p.id), b, u.email); });
  r('POST', '/notas/:id/cancelar', EMITE, ({ u, p, b }) => { const { n, c } = nota(u, p.id); return motor.notas.cancelar(c, n, b, u.email); });
  r('POST', '/notas/:id/verificar', EMITE, async ({ u, p }) => { const { n, c } = nota(u, p.id); await motor.notas.resolver(c.id); return motor.notas.resumo(motor.notas.nota(n.id)); });
  r('GET', '/notas/:id/pdf', TODOS, ({ u, p }) => { const { n, c } = nota(u, p.id); return { arquivo: { nome: `NFSe_${n.numero_nfse}_${c.cnpj}.pdf`, mime: 'application/pdf', conteudo: motor.notas.pdf(c, n) } }; });
  r('GET', '/notas/:id/xml', TODOS, ({ u, p }) => { const { n, c } = nota(u, p.id); exigir(n.xml, 'Esta nota não foi emitida', 409); return { arquivo: { nome: `NFSe_${n.numero_nfse}_${c.cnpj}.xml`, mime: 'application/xml', conteudo: Buffer.from(n.xml, 'utf8') } }; });

  // ---------- folha e lançamentos ----------
  r('POST', '/clientes/:id/pessoas', EQUIPE, ({ u, p, b }) => { const c = cliente(u, p.id); exigir(['EMPREGADO', 'PROLABORE'].includes(b.tipo), 'Tipo inválido'); exigir(Number.isInteger(b.dependentes ?? 0) && (b.dependentes ?? 0) >= 0 && (b.dependentes ?? 0) < 30, 'Dependentes inválido'); db.rodar('INSERT INTO pessoas (cliente_id, nome, tipo, salario, dependentes, desde) VALUES (?,?,?,?,?,?)', c.id, texto(b.nome, 'Nome', 120), b.tipo, cent(b.salario, 'Salário'), b.dependentes ?? 0, exigirComp(b.desde || c.desde)); db.auditar(u.email, 'incluir_pessoa', c.id, { tipo: b.tipo }); jaProcessar(c.id); return { ok: true }; });
  r('DELETE', '/clientes/:id/pessoas/:pid', EQUIPE, ({ u, p }) => { const c = cliente(u, p.id); db.rodar('UPDATE pessoas SET ate = ? WHERE id = ? AND cliente_id = ?', hoje().slice(0, 7), Number(p.pid), c.id); db.auditar(u.email, 'encerrar_pessoa', c.id, { pessoa: Number(p.pid) }); return { ok: true }; });
  r('POST', '/clientes/:id/lancamentos', EQUIPE, ({ u, p, b }) => { const c = cliente(u, p.id); abertoTri(c, b.comp); exigir(['OUTRAS_RECEITAS', 'DEDUCAO', 'CUSTO', 'DESPESA', 'ADICAO', 'EXCLUSAO', 'CREDITO', 'RETENCAO_IRPJ', 'RETENCAO_CSLL'].includes(b.tipo), 'Tipo inválido'); db.rodar('INSERT INTO lancamentos (cliente_id, comp, tipo, valor, descricao, criado_em) VALUES (?,?,?,?,?,?)', c.id, b.comp, b.tipo, cent(b.valor), String(b.descricao || '').slice(0, 200), agoraISO()); db.auditar(u.email, 'lancar', c.id, b); jaProcessar(c.id); return { ok: true }; });
  r('DELETE', '/clientes/:id/lancamentos/:lid', EQUIPE, ({ u, p }) => { const c = cliente(u, p.id), l = db.um('SELECT * FROM lancamentos WHERE id = ? AND cliente_id = ?', Number(p.lid), c.id); exigir(l, 'Lançamento não encontrado', 404); abertoTri(c, l.comp); db.rodar('DELETE FROM lancamentos WHERE id = ?', l.id); db.auditar(u.email, 'apagar_lancamento', c.id, l); jaProcessar(c.id); return { ok: true }; });

  // ---------- apuração, guias e arquivos ----------
  r('POST', '/clientes/:id/apuracoes/:comp/aprovar', GERE, ({ u, p, b }) => { const c = gerir(u, p.id); if (u.papel === 'cliente' && !c.config.termo) { exigir(b.aceito === true, 'Leia e aceite as condições'); db.rodar("UPDATE clientes SET config = json_set(config, '$.termo', json(?)) WHERE id = ?", JSON.stringify(termo(u)), c.id); db.auditar(u.email, 'aceitar_termo', c.id, { versao: TERMO }); } motor.aprovar(c.id, exigirComp(p.comp), b.total, u.email); jaProcessar(c.id); return { ok: true }; });
  r('POST', '/clientes/:id/apuracoes/:comp/reabrir', GERE, ({ u, p }) => { const c = gerir(u, p.id); motor.reabrir(c.id, exigirComp(p.comp), u.email); return { ok: true }; });
  r('POST', '/clientes/:id/processar', GERE, async ({ u, p }) => { const c = gerir(u, p.id); await motor.cicloCliente(c.id); await motor.despachar(); return { ok: true }; });
  r('GET', '/clientes/:id/situacao-fiscal', EQUIPE, async ({ u, p }) => { const c = cliente(u, p.id), pdf = await receita.situacaoFiscal(c); return { arquivo: motor.arquivo(c, null, 'SITUACAO_FISCAL', `SituacaoFiscal_${c.cnpj}_${hoje()}.pdf`, pdf) }; });
  const guia = (u, id) => { const g = db.um('SELECT * FROM guias WHERE id = ?', Number(id)); exigir(g, 'Guia não encontrada', 404); cliente(u, g.cliente_id); return g; };
  r('POST', '/guias/:id/pagar', GERE, ({ u, p }) => { const g = guia(u, p.id); gerir(u, g.cliente_id); exigir(['emitida', 'enviada'].includes(g.estado), 'A guia não está em aberto', 409); motor.pagar(g.id, u.email); db.auditar(u.email, 'marcar_paga', g.cliente_id, { guia: g.id }); return { ok: true }; });
  r('POST', '/guias/:id/reenviar', EQUIPE, async ({ u, p }) => { const g = guia(u, p.id); exigir(['emitida', 'enviada'].includes(g.estado), 'A guia não está em aberto', 409); exigir(motor.enviarGuia(dados.cliente(g.cliente_id), g.id, ':' + aleatorio().slice(0, 8)), 'Informe o e-mail do cliente'); await motor.despachar(); return { ok: true }; });
  /** Guia obtida fora da plataforma (ISS, ICMS, FGTS, CBS/IBS): entra no mesmo fluxo de envio e lembrete. */
  r('POST', '/clientes/:id/guias', EQUIPE, async ({ u, p, b }) => {
    const c = cliente(u, p.id), pdf = b64(b.pdf, 'PDF'); exigir(pdf.subarray(0, 5).toString() === '%PDF-', 'O arquivo não é PDF'); exigir(['ISS', 'ICMS', 'FGTS', 'CBS_IBS', 'INSS', 'DAS', 'OUTRA'].includes(b.tipo), 'Tipo inválido'); exigirComp(b.comp); exigir(dataOk(b.vencimento), 'Vencimento inválido');
    const id = motor.gravarGuia(c, b.comp, b.tipo, texto(b.descricao, 'Descrição', 80), { total: cent(b.valor), vencimento: b.vencimento, pdf, numero: null, linha: String(b.linha || '').replace(/\D/g, '').slice(0, 60) || null }); for (const k of b.tipo === 'CBS_IBS' ? ['CBS_IBS'] : [b.tipo]) motor.fechar(c, b.comp, k, u.email);
    db.auditar(u.email, 'registrar_guia', c.id, { comp: b.comp, tipo: b.tipo, valor: b.valor }); await motor.despachar(); return { id };
  });
  r('GET', '/arquivos/:id', TODOS, ({ u, p }) => { const a = db.um('SELECT * FROM arquivos WHERE id = ?', Number(p.id)); exigir(a, 'Arquivo não encontrado', 404); cliente(u, a.cliente_id); return { arquivo: a }; });

  // ---------- administração ----------
  r('GET', '/usuarios', ['admin'], () => db.todos('SELECT id, email, nome, papel, ativo, vinculado_em, criado_em FROM usuarios ORDER BY papel, email'));
  r('POST', '/usuarios', ['admin'], ({ u, b }) => { exigir(emailValido(b.email), 'E-mail inválido'); exigir(TODOS.includes(b.papel), 'Papel inválido'); return { id: contas.criar({ email: b.email, papel: b.papel }, u.email) }; });
  r('PATCH', '/usuarios/:id', ['admin'], ({ u, p, b }) => { exigir(b.papel === undefined || TODOS.includes(b.papel), 'Papel inválido'); contas.alterar(Number(p.id), { papel: b.papel, ativo: b.ativo }, u.email); return { ok: true }; });
  r('POST', '/usuarios/:id/desvincular', ['admin'], ({ u, p }) => { contas.desvincular(Number(p.id), u.email); return { ok: true }; });
  r('GET', '/auditoria', ['admin'], () => db.todos('SELECT a.*, c.razao FROM auditoria a LEFT JOIN clientes c ON c.id = a.cliente_id ORDER BY a.id DESC LIMIT 300'));
  r('POST', '/clientes/:id/tokens', EQUIPE, ({ u, p, b }) => { const c = cliente(u, p.id), t = 'cv_' + aleatorio(); db.rodar('INSERT INTO tokens_api VALUES (?,?,?,?,NULL)', sha(t), c.id, texto(b.nome, 'Nome', 60), agoraISO()); db.auditar(u.email, 'criar_token', c.id, { nome: b.nome }); return { token: t }; });
  r('DELETE', '/clientes/:id/tokens/:tid', EQUIPE, ({ u, p }) => { const c = cliente(u, p.id); exigir(/^[0-9a-f]{12}$/.test(p.tid), 'Token inválido'); db.rodar('DELETE FROM tokens_api WHERE cliente_id = ? AND substr(id_hash,1,12) = ?', c.id, p.tid); db.auditar(u.email, 'revogar_token', c.id); return { ok: true }; });

  async function tratar({ metodo, caminho, usuario, consulta = {}, corpo = {} }) {
    const doCaminho = rotas.filter((x) => x.re.test(caminho)); exigir(doCaminho.length, 'Não encontrado', 404);
    exigir(usuario, 'Entre para continuar', 401); const x = doCaminho.find((y) => y.metodo === metodo); exigir(x, 'Método não permitido', 405); exigir(x.papeis.includes(usuario.papel), 'Seu perfil não permite esta ação', 403);
    exigir(corpo && typeof corpo === 'object' && !Array.isArray(corpo), 'Corpo inválido');
    return x.f({ u: usuario, p: x.re.exec(caminho).groups || {}, q: consulta, b: corpo });
  }
  /** ERP do cliente: envia receitas com um token que só escreve faturamento da própria empresa. */
  function receitaPorToken(token, b) {
    const t = /^cv_[\w-]{43}$/.test(token || '') && db.um('SELECT * FROM tokens_api WHERE id_hash = ?', sha(token)); exigir(t, 'Token inválido', 401);
    const c = dados.cliente(t.cliente_id); exigir(c.ativo, 'Cliente inativo', 403); db.rodar('UPDATE tokens_api SET usado_em = ? WHERE id_hash = ?', agoraISO(), t.id_hash); const l = Array.isArray(b?.receitas) ? b.receitas : []; exigir(l.length && l.length <= 1000, 'Envie "receitas" com 1 a 1000 itens');
    return db.tx(() => { let novas = 0; for (const x of l) { exigir(dataOk(x.data), 'data inválida (AAAA-MM-DD)'); aberto(c, x.data.slice(0, 7)); if (x.anexo) exigir(ANEXOS.includes(x.anexo), 'anexo inválido'); if (x.tratamentos) exigir(Array.isArray(x.tratamentos) && x.tratamentos.every((y) => TRATAMENTOS.includes(y)), 'tratamentos inválido'); novas += motor.gravarDocumento(c, { tipo: 'ERP', chave: 'erp:' + texto(x.id, 'id', 80), comp: x.data.slice(0, 7), data: x.data, valor: cent(x.valor), anexo: x.anexo, mercado: x.mercado === 'externo' ? 'externo' : 'interno', tratamentos: x.tratamentos, descricao: String(x.descricao || '').slice(0, 200) }, 'erp') ? 1 : 0; } return { recebidas: l.length, novas }; });
  }
  /** Resumo para outro painel do escritório (só leitura): sem certificados, folha, sócios nem conteúdo de notas. */
  function resumoExterno() {
    const comp = compAnterior(), h = hoje();
    return { comp, hoje: h, ambiente: status().ambiente,
      clientes: db.todos(`SELECT c.id, c.cnpj, c.razao, c.regime, c.acesso, a.estado, a.total FROM clientes c LEFT JOIN apuracoes a ON a.cliente_id = c.id AND a.comp = ? WHERE c.ativo = 1 ORDER BY c.razao`, comp),
      guias: db.todos(`SELECT g.id, g.cliente_id, c.razao, g.comp, g.descricao, g.valor, g.multa, g.juros, g.vencimento, g.pagar_ate, g.linha, g.estado, g.enviada_em, g.paga_em, g.arquivo_id IS NOT NULL pdf FROM guias g JOIN clientes c ON c.id = g.cliente_id WHERE c.ativo = 1 AND (g.estado IN ('emitida','enviada') OR (g.estado = 'paga' AND g.comp >= ?)) ORDER BY g.vencimento, c.razao LIMIT 2000`, somarMeses(comp, -1)),
      pendencias: db.todos(`SELECT e.id, e.cliente_id, c.razao, e.comp, e.codigo, e.gravidade, e.aprovavel, e.titulo, e.detalhe FROM excecoes e JOIN clientes c ON c.id = e.cliente_id WHERE e.resolvida_em IS NULL AND c.ativo = 1 ORDER BY e.aprovavel DESC, CASE e.gravidade WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END, e.id LIMIT 500`) };
  }
  function pdfDaGuia(id) { const a = db.um("SELECT f.* FROM guias g JOIN arquivos f ON f.id = g.arquivo_id JOIN clientes c ON c.id = g.cliente_id WHERE g.id = ? AND c.ativo = 1 AND g.estado <> 'substituida'", Number(id)); exigir(a, 'Guia sem PDF', 404); return a; }
  return { tratar, receitaPorToken, resumoExterno, pdfDaGuia };
}
