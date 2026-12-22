// Integra Contador simulado: mesmo contrato de chamadas, nenhuma comunicação externa. Todo documento sai marcado como
// SIMULAÇÃO, sem código de barras. `calcular(cnpj, pedido)` faz o papel do cálculo da Receita.
import { criarPdf } from '../nucleo/pdf.js';
import { reais, centavos, decimal, aplicar } from '../nucleo/dinheiro.js';
import { formatarCnpj } from '../nucleo/documento.js';
import { br, compBR, hoje, diasEntre, ultimoUtil } from '../nucleo/datas.js';
import { vencimento } from '../fiscal/agenda.js';
import { ErroSerpro } from './serpro.js';
import { COD_TRIBUTO } from './receita.js';

const COD = Object.fromEntries(Object.entries(COD_TRIBUTO).map(([k, v]) => [v, Number(k)]));
const comp = (p) => `${String(p).slice(0, 4)}-${String(p).slice(4)}`;
export class SerproSimulado {
  constructor({ db, calcular, calcularMei }) { Object.assign(this, { db, calcular, calcularMei, simulado: true, falhas: {}, chamadas: [] }); this.e = JSON.parse(db.config('simulado', '{"decl":{},"pagas":{},"seq":1000}')); }
  salvar() { this.db.gravarConfig('simulado', JSON.stringify(this.e)); }
  num(p) { return p + String(++this.e.seq).padStart(8, '0'); }
  pdf(titulo, cnpj, linhas) {
    const p = criarPdf({ titulo, marca: 'SIMULAÇÃO' }).texto(titulo, { t: 16, b: true }).texto('Documento de demonstração. Não tem valor fiscal e não pode ser pago.', { cor: '0.7 0.1 0.1', b: true }).espaco().regua().linha('CNPJ', formatarCnpj(cnpj));
    for (const [a, b] of linhas) p.linha(a, b);
    return p.fim().toString('base64');
  }
  marcarPaga(cnpj, c) { this.e.pagas[`${cnpj}:${c}`] = true; this.salvar(); }
  async chamar(cli, rota, sistema, servico, versao, d) {
    this.chamadas.push(servico);
    const f = this.falhas[servico]; if (f) { if (f.uma) delete this.falhas[servico]; if (!f.depois) throw f.erro; }
    const k = (c) => `${cli.cnpj}:${c}`;
    const das = (c, t) => { // em atraso: multa de 0,33% ao dia, até 20%, e juros de 1% no mês do pagamento
      const v = vencimento('DAS', c), h = hoje(), atraso = Math.max(0, diasEntre(v, h)), multa = atraso ? aplicar(t, Math.min(20, atraso * 0.33)) : 0, juros = atraso ? aplicar(t, 1) : 0, fim = ultimoUtil(h.slice(0, 7)), ate = atraso ? (fim < h ? h : fim) : v, n = this.num('07'), total = t + multa + juros;
      return [{ pdf: this.pdf('DAS - Documento de Arrecadação', cli.cnpj, [['Período de apuração', compBR(c)], ['Número', n], ['Vencimento', br(v)], ['Pagar até', br(ate)], ['Principal', reais(t)], ['Multa e juros', reais(multa + juros)], ['Valor total', reais(total)]]),
        detalhamentoDas: { numeroDocumento: n, dataVencimento: v.replace(/-/g, ''), dataLimiteAcolhimento: ate.replace(/-/g, ''), valores: { principal: decimal(t), multa: decimal(multa), juros: decimal(juros), total: decimal(total) } } }];
    };
    let dados;
    switch (servico) {
      case 'TRANSDECLARACAO11': {
        const c = comp(d.pa), t = this.calcular(cli.cnpj, d), valoresDevidos = Object.entries(t).filter(([, v]) => v).map(([n, v]) => ({ codigoTributo: COD[n], valor: decimal(v) }));
        if (d.indicadorComparacao && JSON.stringify([...d.valoresParaComparacao].sort((a, b) => a.codigoTributo - b.codigoTributo)) !== JSON.stringify([...valoresDevidos].sort((a, b) => a.codigoTributo - b.codigoTributo))) throw new ErroSerpro('Os valores informados divergem do cálculo da Receita');
        if (this.e.decl[k(c)] && d.declaracao.tipoDeclaracao === 1) throw new ErroSerpro('MSG_ISN_041 Já existe declaração. O correto é 2');
        dados = [{ valoresDevidos }];
        if (d.indicadorTransmissao) {
          const id = this.num(cli.cnpj.slice(0, 8) + d.pa), total = Object.values(t).reduce((a, b) => a + b, 0);
          this.e.decl[k(c)] = { id, total }; this.salvar();
          const l = [['Período de apuração', compBR(c)], ['Número da declaração', id], ['Valor devido', reais(total)]];
          Object.assign(dados[0], { idDeclaracao: id, declaracao: this.pdf('PGDAS-D - Declaração', cli.cnpj, l), recibo: this.pdf('PGDAS-D - Recibo de entrega', cli.cnpj, l) });
        }
        break;
      }
      case 'GERARDAS12': { const x = this.e.decl[k(comp(d.periodoApuracao))]; if (!x) throw new ErroSerpro('Não há declaração transmitida para o período'); dados = das(comp(d.periodoApuracao), x.total); break; }
      case 'GERARDASPDF21': dados = das(comp(d.periodoApuracao), this.calcularMei(cli.cnpj, comp(d.periodoApuracao))); break;
      case 'CONSDECLARACAO13': dados = { periodos: Object.keys(this.e.decl).filter((x) => x.startsWith(`${cli.cnpj}:${d.anoCalendario}`)).map((x) => ({ periodoApuracao: Number(x.split(':')[1].replace('-', '')), operacoes: [{ indiceDeclaracao: { numeroDeclaracao: this.e.decl[x].id } }, ...(this.e.pagas[x] ? [{ indiceDas: { numeroDas: '1', dasPago: true } }] : [])] })) }; break;
      case 'CONSOLIDARGERARDARF51': { const t = centavos(d.valorImposto); dados = { consolidado: { valorTotalConsolidado: d.valorImposto, valorMultaMora: 0, valorJuros: 0, dataValidadeCalculo: d.vencimento }, numeroDocumento: this.num('09'), darf: this.pdf(`DARF ${d.codigoReceita}`, cli.cnpj, [['Período', d.dataPA], ['Vencimento', br(d.vencimento)], ['Valor', reais(t)]]) }; break; }
      case 'GERARGUIA31': dados = { PDFByteArrayBase64: this.pdf('DARF - DCTFWeb', cli.cnpj, [['Período', `${d.mesPA}/${d.anoPA}`]]) }; break;
      case 'INNOVAMSG63': dados = { conteudo: [{ indicadorMensagensNovas: '0' }] }; break;
      case 'SOLICITARPROTOCOLO91': dados = { protocoloRelatorio: 'SIM', tempoEspera: 1 }; break;
      case 'RELATORIOSITFIS92': dados = { pdf: this.pdf('Relatório de Situação Fiscal', cli.cnpj, [['Pendências', 'nenhuma (simulação)']]) }; break;
      default: throw new ErroSerpro(`Serviço ${servico} não disponível na simulação`);
    }
    this.salvar();
    if (f?.depois) throw f.erro;
    return { dados, mensagens: '' };
  }
}
