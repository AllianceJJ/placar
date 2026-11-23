const nc = require('crypto');
const cfg = $('Configuração').first().json;
const calc = $('Coleta').first().json;
const bruto = $('Ler dados.json atual').first().json || {};
/* 03/11/2026: a senha do painel saiu do no Configuracao (ficava em texto no workflow,
   no historico de versoes e na saida de cada execucao). Agora vem da Variable
   PLACAR_SENHA_PAINEL (n8n > Overview > Variables), lida so aqui dentro e nunca
   devolvida na saida deste no. Sem a Variable, para antes de gravar qualquer coisa. */
let senha = '';
try { senha = String(($vars && $vars.PLACAR_SENHA_PAINEL) || ''); } catch (e) { senha = ''; }
if (!senha) throw new Error('Falta a Variable PLACAR_SENHA_PAINEL no n8n (Overview > Variables) com a senha do painel. Nada foi gravado.');

/* AES-256-GCM com chave derivada por PBKDF2-SHA256, 200.000 iteracoes.
   O WebCrypto do navegador concatena a tag de autenticacao no fim do ciphertext;
   o Node separa. Por isso concatenamos ao cifrar e separamos ao decifrar. */
const derivar = (salt) => nc.pbkdf2Sync(senha, salt, 200000, 32, 'sha256');

const PADRAO = { versao: 1, teto: 350, horizonte: 12, cenarios: null,
  metas: { churnBom: 4, churnLim: 6, crescBom: 2, crescLim: 0, noShowBom: 20, noShowLim: 35,
    convBom: 60, convLim: 40, inadBom: 3, inadLim: 6, ticketMeta: 0 }, meses: [] };

let atual = null;
try {
  if (bruto && bruto.content) atual = JSON.parse(Buffer.from(bruto.content, 'base64').toString('utf8'));
} catch (e) { atual = null; }

let dados = JSON.parse(JSON.stringify(PADRAO));
if (atual && atual.cifrado) {
  try {
    const salt = Buffer.from(atual.salt, 'base64');
    const iv = Buffer.from(atual.iv, 'base64');
    const pacote = Buffer.from(atual.dados, 'base64');
    const tag = pacote.subarray(pacote.length - 16);
    const corpo = pacote.subarray(0, pacote.length - 16);
    const dec = nc.createDecipheriv('aes-256-gcm', derivar(salt), iv);
    dec.setAuthTag(tag);
    dados = JSON.parse(Buffer.concat([dec.update(corpo), dec.final()]).toString('utf8'));
  } catch (e) {
    throw new Error('A senha da Variable PLACAR_SENHA_PAINEL nao abre o dados.json que esta no GitHub. Confira a Variable no n8n. Nada foi gravado.');
  }
} else if (atual && Array.isArray(atual.meses)) {
  dados = Object.assign({}, PADRAO, atual);
}
if (!Array.isArray(dados.meses)) dados.meses = [];

const i = dados.meses.findIndex(m => m && m.mes === calc.mes.mes);
if (i >= 0) dados.meses[i] = calc.mes; else dados.meses.push(calc.mes);
dados.meses.sort((a, b) => String(a.mes).localeCompare(String(b.mes)));
dados.atualizadoEm = new Date().toISOString();
dados.semana = calc.semana;
dados.detalhe = calc.detalhe;
dados.base = calc.base;
dados.diagnostico = calc.diagnostico;

/* O que o professor declarou no app dele, guardado pelo webhook. Viaja junto com
   o apurado do EVO para o painel mostrar os dois lado a lado — a diferenca entre
   os dois e que diz onde o lancamento na grade esta falhando. Se a tabela estiver
   vazia, o painel simplesmente nao mostra a comparacao. */
let declaracoes = [];
try {
  declaracoes = $('Ler declaracoes').all().map(x => x.json)
    .filter(x => x && x.professor && x.periodo)
    .map(x => ({ professor: x.professor, periodo: x.periodo,
      aulasDeclaradas: Number(x.aulasDeclaradas) || 0,
      particularesQtd: Number(x.particularesQtd) || 0,
      aplicouExame: !!x.aplicouExame,
      exameAlunos: Number(x.exameAlunos) || 0,
      exameData: String(x.exameData || ''),
      observacoes: String(x.observacoes || ''),
      enviadoEm: String(x.enviadoEm || '') }));
} catch (e) { declaracoes = []; }
dados.declaracoes = declaracoes;

/* Serie historica da base, para o painel medir crescimento e churn pela
   diferenca entre dois retratos reais em vez de derivar por formula. */
let historico = [];
try { historico = $('Ler historico').all().map(i => i.json).filter(x => x && x.data); } catch (e) { historico = []; }
historico.sort((a, b) => String(a.data).localeCompare(String(b.data)));
dados.historico = historico;

/* 23/11/2026: CORRECOES DO HISTORICO (pedido do Eduard). Outubro saiu com buraco: o n8n
   parou de 20 a 31/10 (limite do plano) e a EVO devolveu erro 500 nos leads de 01/11 a
   09/11. Os numeros abaixo foram refeitos com dados reais (tabela "Leads vistos", lista de
   convertidos da rodada de 01/11 e os contratos ativos de cada foto) e sao aplicados a
   cada rodada, por cima do que estiver gravado. So vale para meses ja fechados: o mes
   corrente sempre vem da Coleta. Para corrigir outro mes, acrescente uma linha aqui.
   - 2026-10: leads 23 (22 cadastrados em outubro que seguem abertos + 1 que converteu em
     novembro), oportunidades 44 (23 abertas + 21 convertidas) e receita recorrente pela
     regra de 11/11 (soma do valor mensal dos contratos ativos em 31/10).
   - 2026-09: venda nova x renovacao (18 + 14), apurado com as vendas de setembro em 08/10. */
const CORRECOES_MES = {
  '2026-09': { vendas_novas: 18, vendas_renovacao: 14 },
  '2026-10': { leads: 23, leads_abertos_no_mes: 23, leads_convertidos: 21, leads_evo: 44, mrr: 103091.71 }
};
/* Mesma regra da receita para as fotos de outubro da serie historica (soma dos planos de cada rodada). */
const CORRECOES_HISTORICO = {
  '2026-10-12': { mrr: 92324.48 }, '2026-10-19': { mrr: 95785.16 },
  '2026-10-27': { mrr: 103022.26 }, '2026-10-31': { mrr: 103091.71 }
};
for (const m of dados.meses) {
  const c = m && CORRECOES_MES[m.mes];
  if (c && m.mes !== calc.mes.mes) Object.assign(m, c, { corrigidoEm: '2026-11-23' });
}
for (const h of dados.historico) {
  const c = h && CORRECOES_HISTORICO[h.data];
  if (c) Object.assign(h, c, { corrigidoEm: '2026-11-23' });
}

const salt2 = nc.randomBytes(16);
const iv2 = nc.randomBytes(12);
const cip = nc.createCipheriv('aes-256-gcm', derivar(salt2), iv2);
const texto = JSON.stringify(dados);
const cifrado = Buffer.concat([cip.update(texto, 'utf8'), cip.final(), cip.getAuthTag()]);
const pacote = { cifrado: 1, atualizadoEm: dados.atualizadoEm,
  salt: salt2.toString('base64'), iv: iv2.toString('base64'), dados: cifrado.toString('base64') };

const escopo = $('Definir escopo').first().json.escopo;
return [{ json: {
  arquivo: JSON.stringify(pacote, null, 2),
  textoPuro: JSON.stringify(dados, null, 2),
  resumo: { titulo: (escopo === 'mes' ? 'fechamento de ' + calc.mes.mes : 'semana ate ' + calc.semana.ate),
    escopo, meses_no_historico: dados.meses.length },
  mes: calc.mes, semana: calc.semana, detalhe: calc.detalhe, base: calc.base,
  declaracoes: declaracoes
} }];