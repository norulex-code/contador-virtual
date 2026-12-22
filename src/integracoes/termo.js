// Termo de autorização do Integra Contador (AUTENTICAPROCURADOR), assinado em XMLDSig com o e-CNPJ do próprio cliente.
// Usado quando o cliente entrega o certificado em vez de dar procuração ao escritório.
import { createHash, createSign, X509Certificate } from 'node:crypto';
const TERMO = 'Autorizo a empresa CONTRATANTE, identificada neste termo de autorização como DESTINATÁRIO, a executar as requisições dos serviços web disponibilizados pela API INTEGRA CONTADOR, onde terei o papel de AUTOR PEDIDO DE DADOS no corpo da mensagem enviada na requisição do serviço web. Esse termo de autorização está assinado digitalmente com o certificado digital do PROCURADOR ou OUTORGADO DO CONTRIBUINTE responsável, identificado como AUTOR DO PEDIDO DE DADOS.';
const AVISO = 'O acesso a estas informações foi autorizado pelo próprio PROCURADOR ou OUTORGADO DO CONTRIBUINTE, responsável pela informação, via assinatura digital. É dever do destinatário da autorização e consumidor deste acesso observar a adoção de base legal para o tratamento dos dados recebidos conforme artigos 7º ou 11º da LGPD (Lei n.º 13.709, de 14 de agosto de 2018), aos direitos do titular dos dados (art. 9º, 17 e 18, da LGPD) e aos princípios que norteiam todos os tratamentos de dados no Brasil (art. 6º, da LGPD).';
const FINAL = 'A finalidade única e exclusiva desse TERMO DE AUTORIZAÇÃO, é garantir que o CONTRATANTE apresente a API INTEGRA CONTADOR esse consentimento do PROCURADOR ou OUTORGADO DO CONTRIBUINTE assinado digitalmente, para que possa realizar as requisições dos serviços web da API INTEGRA CONTADOR em nome do AUTOR PEDIDO DE DADOS (PROCURADOR ou OUTORGADO DO CONTRIBUINTE).';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const DS = 'http://www.w3.org/2000/09/xmldsig#', C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';

export function termoAssinado({ contratante, autor, hoje, ate, key, cert }) {
  // O XML já nasce na forma canônica (atributos em ordem alfabética, elementos vazios com tag de fechamento).
  const v = (n, atr) => `<${n} ${Object.entries(atr).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${k}="${esc(x)}"`).join(' ')}></${n}>`;
  const dados = `<dados>${v('sistema', { id: 'API Integra Contador' })}${v('termo', { texto: TERMO })}${v('avisoLegal', { texto: AVISO })}${v('finalidade', { texto: FINAL })}${v('dataAssinatura', { data: hoje.replace(/-/g, '') })}${v('vigencia', { data: ate.replace(/-/g, '') })}`
    + `${v('destinatario', { numero: contratante.cnpj, nome: contratante.nome, tipo: 'PJ', papel: 'contratante' })}${v('assinadoPor', { numero: autor.cnpj, nome: autor.nome, tipo: 'PJ', papel: 'autor pedido de dados' })}</dados>`;
  const raiz = `<termoDeAutorizacao>${dados}</termoDeAutorizacao>`;
  const digest = createHash('sha256').update(raiz, 'utf8').digest('base64');
  const info = (ns) => `<SignedInfo${ns}><CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod><SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></SignatureMethod><Reference URI=""><Transforms><Transform Algorithm="${DS}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  const assinatura = createSign('RSA-SHA256').update(info(` xmlns="${DS}"`), 'utf8').sign(key, 'base64');
  const x509 = new X509Certificate(cert).raw.toString('base64');
  return `<?xml version="1.0" encoding="UTF-8"?><termoDeAutorizacao>${dados}<Signature xmlns="${DS}">${info('')}<SignatureValue>${assinatura}</SignatureValue><KeyInfo><X509Data><X509Certificate>${x509}</X509Certificate></X509Data></KeyInfo></Signature></termoDeAutorizacao>`;
}
