// Textos dos e-mails enviados ao cliente e a memória de cálculo em PDF.
import { reais } from '../nucleo/dinheiro.js';
import { br, compBR } from '../nucleo/datas.js';
import { formatarCnpj } from '../nucleo/documento.js';
import { criarPdf } from '../nucleo/pdf.js';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function htmlDe(texto, { escritorio, url }) {
  const p = texto.split('\n\n').map((b) => `<p style="margin:0 0 14px">${esc(b).replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f3f5f4;font:15px/1.55 Arial,sans-serif;color:#17231f"><div style="max-width:560px;margin:0 auto;padding:28px 20px"><div style="background:#fff;border:1px solid #dbe2df;border-radius:10px;padding:26px"><p style="margin:0 0 18px;font-weight:bold;color:#0b5a45">${esc(escritorio)}</p>${p}${url ? `<p style="margin:22px 0 0"><a href="${esc(url)}" style="background:#0b5a45;color:#fff;padding:11px 18px;border-radius:7px;text-decoration:none">Abrir o portal</a></p>` : ''}</div></div></body></html>`;
}
export const emailGuia = (c, g) => ({
  assunto: `${g.descricao} de ${compBR(g.comp)}: ${reais(g.valor)}, vence em ${br(g.vencimento)}`,
  texto: `Olá,\n\nSegue em anexo a guia da ${c.razao} (${formatarCnpj(c.cnpj)}).\n\n${g.descricao}\nCompetência: ${compBR(g.comp)}\nValor: ${reais(g.valor)}${g.multa + g.juros ? ` (inclui ${reais(g.multa + g.juros)} de multa e juros)` : ''}\nVencimento: ${br(g.vencimento)}${g.pagar_ate && g.pagar_ate !== g.vencimento ? `\nPagar até: ${br(g.pagar_ate)}` : ''}${g.linha ? `\nCódigo para pagamento: ${g.linha}` : ''}\n\nPague somente pela guia em PDF deste e-mail ou pelo portal. Não enviamos troca de dados de pagamento por mensagem.`,
});
export const emailLembrete = (c, g) => ({ assunto: `Lembrete: ${g.descricao} vence em ${br(g.vencimento)}`, texto: `Olá,\n\nA guia de ${g.descricao} da ${c.razao}, no valor de ${reais(g.valor)}, vence em ${br(g.vencimento)} e ainda não consta como paga.\n\nA guia está em anexo. Se você já pagou, desconsidere este aviso.` });
export const emailPedido = (c, comp) => ({ assunto: `Confirme o faturamento de ${compBR(comp)}`, texto: `Olá,\n\nPara apurar os impostos da ${c.razao}, confirme o faturamento de ${compBR(comp)} no portal. Se não houve faturamento, informe também: a declaração sem movimento é obrigatória.\n\nAssim que você confirmar, a apuração segue e a guia chega por e-mail.` });
export const emailSemGuia = (c, comp) => ({ assunto: `Declaração de ${compBR(comp)} entregue, sem valor a pagar`, texto: `Olá,\n\nA declaração da ${c.razao} referente a ${compBR(comp)} foi entregue. Não há guia a pagar neste mês.\n\nO recibo está disponível no portal.` });

export const emailAutorizar = (c, comp, total) => ({ assunto: `Autorize a declaração de ${compBR(comp)}: ${reais(total)}`, texto: `Olá,\n\nO cálculo de ${compBR(comp)} da ${c.razao} está pronto: ${reais(total)}.\n\nEntre no portal, confira o resumo e autorize o envio. A declaração só segue e a guia só é gerada depois da sua autorização.` });

export const emailMensais = (c, comp, n, total) => ({ assunto: `Notas de ${compBR(comp)} prontas para conferir: ${reais(total)}`, texto: `Olá,\n\n${n === 1 ? 'A nota mensal' : `As ${n} notas mensais`} da ${c.razao} de ${compBR(comp)} ${n === 1 ? 'está pronta' : 'estão prontas'}, no total de ${reais(total)}.\n\nEntre no sistema, abra Notas, confira a lista e autorize. Nenhuma nota é emitida sem a sua autorização.` });

/** Texto da pendência para o dono da empresa, no modo autônomo. `acao` diz qual formulário a tela abre. */
const DONO = {
  CLASSIFICACAO: ['enquadramento', 'Confirme o que a empresa faz', 'A atividade define a tabela de imposto do Simples. Sugerimos uma pelo cadastro da Receita. Uma escolha errada muda o valor do imposto: na dúvida, consulte um contador.'],
  FATURAMENTO: ['faturamento'], HISTORICO_INCOMPLETO: ['historico', 'Informe o faturamento dos meses anteriores', 'O imposto do Simples depende do que a empresa vendeu nos 12 meses anteriores. Os valores estão nas declarações já entregues, no portal do Simples Nacional.'],
  FOLHA_INCOMPLETA: ['folha', 'Informe a folha de pagamento', 'Nesta atividade, o imposto muda conforme o que a empresa paga de salários, pró-labore e encargos.'],
  APROVACAO: ['autorizar'], ACESSO: ['certificado', 'A Receita não aceitou o acesso', 'Envie o certificado digital da empresa de novo e confira se ele está válido.'], CERTIFICADO: ['certificado', null, 'Sem o certificado válido, a plataforma não declara nem emite notas pela empresa.'],
  EMAIL: ['ajustes', 'Informe o e-mail que recebe as guias', 'As guias e os avisos saem para esse endereço.'], CADASTRO: ['ajustes'], RECEITA: ['tentar'], MENSAGEM: ['resolver'], SITUACAO: ['reabrir', 'As notas mudaram depois da declaração', 'Uma nota foi incluída ou cancelada depois da entrega. Se isso muda o faturamento do mês, abra uma declaração corrigida.'],
  PGDASD_2027: ['resolver', 'Declare este mês no portal do Simples Nacional'], INADIMPLENTE: ['guia', null, 'Pague e marque como paga na lista de guias. Se passou do prazo, gere a guia atualizada no portal do Simples Nacional.'], MINIMO: ['resolver'],
  NOTAS_MES: ['notas'], SUBLIMITE: ['contador'], EXCLUIDA: ['contador'], LIMITE: ['contador'], DCTFWEB: ['contador', 'Feche a folha no eSocial'],
};
export const RESOLVE_DONO = Object.keys(DONO).filter((k) => ['resolver', 'reabrir'].includes(DONO[k][0]));
export function pendenciaDoDono(e) {
  const [acao, titulo, detalhe] = DONO[e.codigo] || ['ver'];
  const d = (detalhe || e.detalhe || '').replace('É a primeira apuração deste cliente na plataforma.', 'É a primeira declaração feita por aqui.').replace('O cliente está no modo com revisão.', 'Você pediu para autorizar cada envio.');
  return { id: e.id, codigo: e.codigo, comp: e.comp, gravidade: e.gravidade, acao, titulo: titulo || e.titulo.replace('Conferir e aprovar', 'Confira e autorize'), detalhe: d };
}

/** Memória de cálculo em PDF. */
export function memoria(c, r, { escritorio, simulado }) {
  const p = criarPdf({ titulo: `Memória de cálculo ${compBR(r.comp)}`, marca: simulado ? 'SIMULAÇÃO' : null }), pc = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 4 }) + '%';
  const sec = (t) => p.espaco(8).texto(t, { b: true, t: 12 }).regua();
  p.texto('Memória de cálculo', { t: 18, b: true }).texto(`${c.razao} | CNPJ ${formatarCnpj(c.cnpj)}`).texto(`Competência ${compBR(r.comp)} | Regime ${{ MEI: 'MEI (SIMEI)', SIMPLES: 'Simples Nacional', PRESUMIDO: 'Lucro Presumido', REAL: 'Lucro Real trimestral' }[r.regime]}`);
  if (r.regime === 'SIMPLES') {
    sec('Base'); p.linha('Receita do mês', reais(r.receita)).linha('Receita acumulada em 12 meses (RBT12), mercado interno', reais(r.rbt12.interno));
    if (r.rbt12.externo) p.linha('RBT12, mercado externo', reais(r.rbt12.externo));
    if (r.fatorR) p.linha(`Fator R: folha ${r.fatorR.folha == null ? '-' : reais(r.fatorR.folha)} / receita ${r.fatorR.receita == null ? '-' : reais(r.fatorR.receita)}`, `${r.fatorR.valor.toFixed(2)} (Anexo ${r.fatorR.anexo})`);
    for (const l of r.linhas) { sec(l.descricao || `Anexo ${l.anexo}`); p.linha('Receita', reais(l.valor)).linha(`Anexo ${l.anexo}, faixa ${l.faixa}: nominal ${pc(l.nominal)}, dedução ${reais(l.deducao)}`, `efetiva ${pc(l.efetiva)}`).linha('Valor', reais(l.total), { b: true }); }
  } else if (r.receita !== undefined) { sec('Base'); p.linha('Receita do mês', reais(r.receita)); if (r.mensal.creditos) p.linha('Base de créditos', reais(r.mensal.creditos)); }
  if (r.trimestral) { const t = r.trimestral; sec(`${t.trimestre}º trimestre`); if (t.receita !== undefined) p.linha('Receita bruta', reais(t.receita)); if (t.ajustado !== undefined) p.linha('Lucro contábil', reais(t.contabil)).linha('Lucro ajustado', reais(t.ajustado)).linha('Prejuízo compensado', reais(t.compensadoIrpj)); if (t.excedente) p.linha('Receita sujeita ao acréscimo da LC 224/2025', reais(t.excedente)); p.linha('Base do IRPJ', reais(t.baseIrpj)).linha('Base da CSLL', reais(t.baseCsll)).linha('IRPJ 15%', reais(t.irpj)).linha('Adicional de 10%', reais(t.adicional)); }
  sec('Tributos'); for (const [k, v] of Object.entries(r.tributos)) if (v) p.linha(k, reais(v)); p.linha('Total', reais(r.total), { b: true, t: 12 });
  if (r.avisos.length) { sec('Observações'); for (const a of new Set(r.avisos)) p.texto(a, { t: 9 }); }
  return p.espaco().texto(`${escritorio}. A guia e a declaração oficiais prevalecem sobre esta memória.`, { t: 8, cor: '0.4 0.45 0.5' }).fim();
}
