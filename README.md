# Contador-pessoal

Cadastre o cliente pelo CNPJ ou pelo certificado digital A1. A plataforma busca o cadastro, reúne o faturamento, apura os tributos, confere com a Receita, transmite o PGDAS-D, emite as guias oficiais e as notas de serviço, envia ao cliente por e-mail, lembra do vencimento e acompanha o pagamento.

Node 22.13 ou mais novo e `openssl`. Nenhuma dependência de npm.

## Ver funcionando agora

```bash
node demo/demo.js
```

Abra `http://localhost:8099/demo/equipe` (escritório), `/demo/cliente` (portal) ou `/demo/novo` (dono que ainda vai cadastrar a empresa). São empresas fictícias em um banco em memória; nada sai do computador. Com `DEMO_UNICA=1`, a demonstração mostra as telas de uma empresa só.

Quando há apenas uma empresa ativa, a equipe abre direto nas telas dela (Início, Notas, Honorários, Impostos, Pró-labore, Agenda e Configurações). Com duas ou mais, volta a lista de clientes.

## Notas mensais

Em Notas, cadastre quem paga todo mês o mesmo valor. No começo do mês a plataforma prepara a lista, avisa por e-mail e espera: uma pessoa confere e autoriza o lote. O mês, o ano e o vencimento da descrição são preenchidos por `{mes}`, `{ano}` e `{vencimento}`. Quando já existe nota do mesmo cliente no mês, ela não é repetida sem confirmação.

## O que é automático e o que não é

| | Automático | Você faz |
|---|---|---|
| **MEI** | DAS-MEI todo mês, só com o CNPJ e o acesso à Receita | DASN-SIMEI anual |
| **Simples Nacional** | Cálculo, conferência com a Receita, PGDAS-D, DAS, reemissão em atraso, baixa do pagamento | DEFIS; PGDAS-D a partir de 01/2027 (veja abaixo) |
| **Lucro Presumido** | DARF de PIS, Cofins, IRPJ e CSLL | DCTFWeb/MIT, SPED, guia de ISS e ICMS |
| **Lucro Real** | Cálculo e DARF, sempre depois da sua aprovação | Escrituração, LALUR, DCTFWeb/MIT, SPED, ISS e ICMS |
| **Notas de serviço (MEI e Simples)** | Numeração, assinatura, envio, registro no faturamento e conferência quando o governo não responde | Preencher a nota e confirmar |
| **Folha** | Estimativa e guia da DCTFWeb já fechada | eSocial, FGTS Digital |
| **CBS e IBS (2027)** | Estimativa e aviso de prazo | Apuração assistida e guia no portal oficial |

Guias feitas em outros portais podem ser registradas na ficha do cliente e seguem o mesmo envio e os mesmos lembretes.

A plataforma para e pede sua decisão quando: é a primeira apuração do cliente; o enquadramento não foi confirmado (na advocacia do Simples ele é automático: Anexo IV); o faturamento foge muito da média; o cálculo da Receita difere do nosso em mais de R$ 0,05; falta histórico, folha ou acesso; o limite ou sublimite foi ultrapassado; ou é Lucro Real.

### Modo autônomo (MEI e Simples Nacional)

O dono cuida da própria empresa, sem passar pela equipe: cadastra, confirma a atividade, completa o histórico e a folha, confere o mês e autoriza a declaração. No MEI, a guia sai sem perguntas.

- O administrador inclui a pessoa em **Usuários**, como "Dono de empresa". Para uma empresa já cadastrada, marque **Modo autônomo** na ficha.
- Toda declaração do Simples espera a autorização do dono, salvo se ele escolher o envio automático. O aceite das condições fica na auditoria.
- Em produção, a prova de que a empresa é da pessoa é o e-CNPJ A1. `ICP_BRASIL_RAIZES` aponta para as raízes oficiais; sem elas, o cadastro pelo dono é recusado. A revogação do certificado não é consultada.
- Fora do modo: folha no eSocial, declarações anuais, tributos fora do DAS e escrituração contábil, que continua obrigatória para micro e pequenas empresas e é assinada por contador (Código Civil, arts. 1.179 e 1.182). O MEI é dispensado.

### Notas de serviço (NFS-e nacional)

O dono da empresa, no portal, ou a equipe emite e cancela a nota. A nota vai assinada com o A1 da empresa, enviado pela tela, e entra sozinha no faturamento do mês.

- Na simulação, a nota não existe no sistema nacional. Com `NFSE_TESTE=1`, ela vai ao ambiente de testes do governo: exige o certificado real e não tem valor fiscal.
- Cada nota é gravada antes do envio. Sem resposta, a plataforma pergunta ao governo se ela saiu e só então libera outra.
- A numeração usa a série 500. Se outro sistema da empresa já usou o número, a série muda.
- O PDF é um resumo. O DANFSe oficial é baixado no portal nacional com a chave de acesso.
- Não atende: Lucro Presumido e Real, obras e eventos (exigem dados próprios), exportação de serviço, substituição de nota e **notas com data a partir de 01/2027**, bloqueadas em produção até a publicação do esquema com CBS e IBS do Simples.

### Notas por cliente

A aba **Por cliente** da ficha soma as notas emitidas por tomador e por mês, pelo CNPJ ou CPF. É o valor bruto das notas, não o recebido. Notas anteriores ao início do acompanhamento entram só nesse resumo, pelo XML ou digitadas, e nunca no cálculo do imposto. O próprio escritório também se cadastra como empresa: as notas de honorários são o faturamento dele.

### De onde vem o faturamento

O CNPJ sozinho não revela quanto a empresa vendeu. As fontes são:

1. **NFS-e nacional**: as emitidas aqui entram na hora; as emitidas em outro lugar são buscadas com o certificado A1 do cliente (exceto MEI).
2. **NF-e e NFC-e**: XML enviado na ficha ou no portal. A Receita não devolve ao emissor as notas que ele próprio emitiu.
3. **Sistema de vendas**: `POST /api/v1/receitas` com o token da empresa.
4. **Confirmação**: o cliente recebe um e-mail e informa o valor no portal.

```bash
curl -X POST https://SEU-ENDERECO/api/v1/receitas -H "Authorization: Bearer cv_..." -H "Content-Type: application/json" -d '{"receitas":[{"id":"pedido-123","data":"2026-11-05","valor":150000}]}'
```

`valor` em centavos. Repetir o mesmo `id` não duplica.

## Instalar

1. Copie `.env.example` para `.env` e preencha. Comece com `AMBIENTE=simulado`.
2. No Google Cloud, crie um cliente OAuth do tipo "Aplicativo da Web" e cadastre **somente** esta URL de redirecionamento: `https://SEU-ENDERECO/api/auth/google/retorno`. Este fluxo não usa client secret.
3. Coloque um proxy HTTPS (Caddy, Nginx, Cloudflare) na frente da porta 8080.
4. Inicie e entre com a conta de `ADMIN_EMAIL`.

```bash
node --env-file=.env src/servidor.js
```

Ou, com o e-CNPJ do escritório em `segredos/escritorio.pfx`:

```bash
docker compose up -d --build
```

## Ir para produção

1. **Contrate o Integra Contador** na loja do Serpro com o e-CNPJ do escritório. É pago por chamada. Copie as chaves para `SERPRO_CONSUMER_KEY` e `SERPRO_CONSUMER_SECRET`.
2. **Acesso a cada cliente**, de uma das formas:
   - procuração eletrônica do cliente para o CNPJ do escritório, no portal de serviços da Receita, com os serviços de Simples Nacional, SIMEI, Sicalc, DCTFWeb, Situação Fiscal e Caixa Postal; ou
   - certificado A1 do cliente enviado na ficha.
3. Configure o SMTP e mude para `AMBIENTE=producao` **com outro arquivo em `BANCO`**. O sistema se recusa a usar em produção um banco criado na simulação.
4. **Faça o primeiro mês com um cliente só, em modo "Sempre com minha aprovação"**, e compare a declaração, a guia e o recibo no portal do Simples Nacional.

Um contador com registro ativo no CRC deve responder pelas apurações.

## Ligar a outro painel do escritório

`GET /api/v1/painel` devolve clientes, guias em aberto e pendências em JSON, e `GET /api/v1/painel/guias/ID/pdf` devolve o PDF da guia. É só leitura e fica desligado enquanto `PAINEL_TOKEN_SHA256` estiver vazio. O token dá acesso a dados fiscais de todos os clientes: guarde-o só no servidor do outro painel, nunca no navegador.

```bash
T=cvp_$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'); echo "token: $T"; printf %s "$T" | openssl dgst -sha256
```

O resultado do segundo comando vai em `PAINEL_TOKEN_SHA256`. Para revogar, troque o valor e reinicie.

## Limites conhecidos

- **Ainda não foi testado contra o Serpro, a Receita e o ambiente nacional da NFS-e reais.** Os formatos vieram de clientes públicos dessas APIs e os testes usam respostas simuladas. Na simulação, o "cálculo da Receita" é o da própria plataforma, então a conferência só tem valor em produção.
- **PGDAS-D de 2027**: as atividades mudam e a nova API ainda não foi publicada. A plataforma calcula, mas não transmite competências a partir de 01/2027.
- **A conferir com o responsável técnico**: códigos de DARF em `src/fiscal/agenda.js`; dedução simplificada e por dependente do IRRF em `src/fiscal/parametros.js`; tabela do INSS e salário mínimo de 2027, que dependem de publicação; acréscimo de presunção da LC 224/2025, que está em discussão judicial.
- Um CNPJ por cliente: empresas com filiais precisam de apuração consolidada, que não está pronta. Também não cobre regimes especiais, IPI fora do Simples, retenções na fonte sobre terceiros nem ICMS.
- Os vencimentos consideram feriados nacionais, não os estaduais e municipais.
- Rode uma única instância.

## Segurança

- Login só com o Google, ID Token validado no servidor, identidade pelo `sub`. Contas são criadas por um administrador, nunca automaticamente.
- Certificados cifrados com AES-256-GCM; a chave fica fora do banco, em `CHAVE_MESTRA`. Perdê-la obriga a reenviar os certificados.
- O cliente só vê a própria empresa. Tudo o que altera dados fica na auditoria.
- Uma transmissão sem resposta nunca é repetida antes de consultar a Receita.
- Cópia de segurança:

```bash
node --env-file=.env src/ferramentas/backup.js ./copia-do-dia.db
```

## Testes

```bash
npm test
```

`src/fiscal` calcula, `src/integracoes` fala com o mundo externo, `src/automacao/motor.js` conduz o mês, `src/auth` cuida do login, `src/api.js` define quem pode o quê e `publico` é a interface.
