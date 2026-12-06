/* CheckFit - servidor de notificações
   - agendar: o app pede um aviso para daqui a X segundos (fim do descanso do treino)
   - enviarAgendado: fila que dispara o aviso na hora certa (Cloud Tasks)
   - testar: envia uma notificação de teste
   - lembretesTick: a cada 15 min envia os lembretes do dia (refeições, água, peso, sequência, cartas, suplementos e remédios)
   - lerPlano: lê o plano alimentar (foto ou PDF) com IA e devolve no formato do app
   - estimarRefeicao: estima calorias de comida fora do plano
   - lerBio: lê o relatório da balança de bioimpedância (print ou foto) e devolve os campos do app
   - estimarProteina: estima os gramas de proteína dos alimentos do plano e dos extras sem tabela
   - gerarTreino: monta uma sugestão de treino semanal a partir do questionário do assistente (ou o rascunho do personal, com cod)
   - gerarPlano: rascunho de plano alimentar para a nutricionista revisar e enviar ao paciente (só profissional) */
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {onTaskDispatched} = require('firebase-functions/v2/tasks');
const {onSchedule} = require('firebase-functions/v2/scheduler');
const {setGlobalOptions} = require('firebase-functions/v2');
const admin = require('firebase-admin');
const {getFunctions} = require('firebase-admin/functions');

admin.initializeApp();
setGlobalOptions({region: 'us-central1', memory: '256MiB', maxInstances: 5});
const db = admin.firestore();
const SITE = 'https://checkfitapp.com.br/';

async function enviar(uid, L, msg) {
  const tokens = (L.tokens || []).filter(Boolean);
  if (!tokens.length) return 0;
  const r = await admin.messaging().sendEachForMulticast({
    tokens,
    webpush: {
      headers: {Urgency: 'high', TTL: String(msg.ttl || 600)},
      notification: {title: msg.titulo, body: msg.corpo, icon: SITE + 'icon-192.png', tag: msg.tag || undefined},
      fcmOptions: {link: msg.url || SITE}
    },
    data: {tag: msg.tag || '', url: msg.url || SITE}
  });
  const ruins = [];
  r.responses.forEach((x, i) => {
    const c = !x.success && x.error && x.error.code;
    if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token' || c === 'messaging/invalid-argument') ruins.push(tokens[i]);
    else if (!x.success) console.warn('falha ao enviar', uid, c);
  });
  if (ruins.length) await db.doc('lembretes/' + uid).update({tokens: admin.firestore.FieldValue.arrayRemove(...ruins)});
  return r.successCount;
}

const txt = (v, max, padrao) => String(v || padrao).slice(0, max);

exports.agendar = onCall(async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const seg = Math.max(5, Math.min(900, Math.round(+(req.data && req.data.seg) || 0)));
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  await db.doc('lembretes/' + uid).set({descanso: id}, {merge: true});
  await getFunctions().taskQueue('locations/us-central1/functions/enviarAgendado').enqueue(
    {uid, id, tag: 'descanso', titulo: txt(req.data.titulo, 80, 'Descanso concluído ⏱️'), corpo: txt(req.data.corpo, 160, 'Hora da próxima série! 💪')},
    {scheduleDelaySeconds: seg + 2}
  );
  return {id};
});

exports.enviarAgendado = onTaskDispatched({retryConfig: {maxAttempts: 2, minBackoffSeconds: 5}, rateLimits: {maxConcurrentDispatches: 20}}, async (req) => {
  const {uid, id, tag, titulo, corpo} = req.data || {};
  if (!uid) return;
  const s = await db.doc('lembretes/' + uid).get();
  if (!s.exists) return;
  const L = s.data();
  if (tag === 'descanso' && L.descanso !== id) return; /* cancelado ou substituído pelo app */
  await enviar(uid, L, {titulo, corpo, tag, ttl: 120});
  if (tag === 'descanso') await db.doc('lembretes/' + uid).update({descanso: null});
});

exports.testar = onCall(async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const s = await db.doc('lembretes/' + uid).get();
  if (!s.exists) throw new HttpsError('failed-precondition', 'Ative as notificações primeiro.');
  const n = await enviar(uid, s.data(), {titulo: 'CheckFit 🔔', corpo: 'Notificações ativadas! É assim que seus lembretes vão chegar.', tag: 'teste'});
  return {enviados: n};
});

/* ---------- lembretes do dia ---------- */
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const hm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; };
function eventos(L, agora) {
  const tz = typeof L.tz === 'number' ? L.tz : -180, P = Object.assign({refeicoes: true, agua: false, peso: false, pesoHora: '07:30', seq: true, carta: true, rem: true, remNome: false, remRep: true}, L.prefs || {});
  const out = [], hojeLoc = ymd(agora + tz * 60000);
  [0, 1].forEach((k) => {
    const data = ymd(Date.parse(hojeLoc + 'T00:00:00Z') + k * 864e5), base = Date.parse(data + 'T00:00:00Z') - tz * 60000;
    const add = (min, ev) => { if (min != null) out.push(Object.assign({t: base + min * 60000, data}, ev)); };
    if (P.refeicoes) (L.refeicoes || []).forEach((r) => add(hm(r.h), {tipo: 'ref', id: r.id, n: r.n}));
    if (P.agua) [600, 780, 960, 1140].forEach((m) => add(m, {tipo: 'agua'}));
    if (P.peso) add(hm(P.pesoHora) == null ? 450 : hm(P.pesoHora), {tipo: 'peso'});
    if (P.seq) add(1230, {tipo: 'seq'});
    if (P.carta && (L.cartas || []).includes(data)) add(540, {tipo: 'carta'});
    if (P.rem) (L.remedios || []).forEach((m) => {
      if (!remHoje(m, data)) return;
      (m.hs || []).forEach((h) => { const x = hm(h); if (x == null) return; add(x, {tipo: 'rem', id: m.id, h, m}); if (P.remRep !== false) add(x + 30, {tipo: 'rem', id: m.id, h, m, rep: true}); });
      if (m.ae) { const falta = Math.round((Date.parse(m.ae + 'T00:00:00Z') - Date.parse(data + 'T00:00:00Z')) / 864e5); if (falta === 5 || falta === 1) add(540, {tipo: 'est', id: m.id, m, falta}); }
    });
  });
  return out.sort((a, b) => a.t - b.t);
}
function remHoje(m, data) {
  if (m.ini && data < m.ini) return false;
  if (m.d === 'semana') return (m.wd || []).includes(new Date(data + 'T12:00:00Z').getUTCDay());
  if (m.d === 'alterna') return Math.round((Date.parse(data + 'T00:00:00Z') - Date.parse((m.ini || data) + 'T00:00:00Z')) / 864e5) % 2 === 0;
  return true;
}
const REM_IC = {remedio: '💊', suplemento: '🧴', vitamina: '🍊'};
function remMsg(evs, P) {
  const nome = !!P.remNome, rep = evs[0].rep, ms = evs.map((e) => e.m), so = (t) => ms.every((m) => (m.t || 'suplemento') === t);
  let titulo;
  if (nome) { const ns = ms.map((m) => m.n); titulo = (REM_IC[ms[0].t] || '💊') + ' ' + (ns.length > 1 ? ns.slice(0, -1).join(', ') + ' e ' + ns[ns.length - 1] : ns[0]); }
  else titulo = so('remedio') ? '💊 Hora da sua medicação' : ms.every((m) => m.t !== 'remedio') ? '🧴 Hora do seu suplemento' : '💊 Hora dos seus suplementos e remédios';
  const corpo = rep ? 'Você ainda não marcou como tomado. Toque para abrir e marcar.' : (nome && ms.length === 1 && ms[0].dose ? ms[0].dose + ' · ' : '') + 'Toque para abrir o CheckFit e marcar como tomado.';
  return {titulo: titulo.slice(0, 90), corpo, tag: 'rem-' + evs[0].h, url: SITE + '#rem'};
}
function registrou(d) {
  if (!d) return false;
  const meals = Object.values(d.meals || {}).some((r) => r && (r.skip || (r.extras || []).length || Object.values(r.items || {}).some((i) => i && i.on)));
  return meals || (d.agua || []).length > 0 || +d.peso > 0 || (d.treinos || []).length > 0 || (d.musc || []).length > 0 || Object.keys(d.tomas || {}).length > 0;
}
function mensagem(ev, d, L) {
  if (ev.tipo === 'ref') { const r = d && d.meals && d.meals[ev.id]; if (r && (r.skip || (r.extras || []).length || Object.values(r.items || {}).some((i) => i && i.on))) return null; return {titulo: '🍽️ ' + (ev.n || 'Hora da refeição'), corpo: 'Hora da refeição! Marque no CheckFit quando terminar.', tag: 'ref-' + ev.id}; }
  if (ev.tipo === 'agua') { const ml = ((d && d.agua) || []).reduce((a, x) => a + (+x || 0), 0); if (ml >= (L.aguaMeta || 2000)) return null; return {titulo: '💧 Hora de beber água', corpo: 'Um copo agora ajuda a bater a sua meta de hoje.', tag: 'agua'}; }
  if (ev.tipo === 'peso') { if (d && +d.peso > 0) return null; return {titulo: '⚖️ Registre seu peso', corpo: 'Leva 5 segundos e mantém sua evolução em dia.', tag: 'peso'}; }
  if (ev.tipo === 'seq') { if (registrou(d)) return null; return {titulo: '🔥 Sua sequência te espera', corpo: 'Registre qualquer coisa hoje para manter seus dias de presença.', tag: 'seq'}; }
  if (ev.tipo === 'est') return {titulo: L.prefs && L.prefs.remNome ? '📦 ' + ev.m.n + ' está acabando' : '📦 Um item está acabando', corpo: 'Pelas suas marcações, dura mais ' + ev.falta + (ev.falta === 1 ? ' dia' : ' dias') + '. Hora de repor.', tag: 'est-' + ev.id, url: SITE + '#rem'};
  if (ev.tipo === 'carta') return {titulo: '💌 Chegou uma carta sua', corpo: 'Você escreveu para o seu eu de hoje. Abra no CheckFit.', tag: 'carta'};
  return null;
}
async function processar(doc, agora) {
  const uid = doc.id, L = doc.data();
  if (!L.ativo || !(L.tokens || []).length) { await doc.ref.update({prox: agora + 7 * 864e5}); return; }
  const evs = eventos(L, agora), desde = Math.max(L.ultimo || 0, agora - 20 * 60000);
  const devidos = evs.filter((e) => e.t > desde && e.t <= agora), cache = {};
  const P = Object.assign({remNome: false}, L.prefs || {}), grupos = {};
  for (const ev of devidos) {
    if (!(ev.data in cache)) { const s = await db.doc(`users/${uid}/dias/${ev.data}`).get(); cache[ev.data] = s.exists ? s.data() : null; }
    if (ev.tipo === 'rem') {
      const d = cache[ev.data];
      if (d && d.tomas && d.tomas[ev.id + '@' + ev.h]) continue;
      const g = ev.data + ev.h + (ev.rep ? 'r' : ''); (grupos[g] = grupos[g] || []).push(ev); continue;
    }
    const m = mensagem(ev, cache[ev.data], L);
    if (m) await enviar(uid, L, m);
  }
  for (const g of Object.values(grupos)) await enviar(uid, L, remMsg(g, P));
  const prox = (evs.find((e) => e.t > agora) || {t: agora + 864e5}).t;
  await doc.ref.update({ultimo: agora, prox});
}
exports.lembretesTick = onSchedule({schedule: 'every 15 minutes', timeZone: 'America/Belem'}, async () => {
  const agora = Date.now();
  const q = await db.collection('lembretes').where('prox', '<=', agora).limit(500).get();
  for (const doc of q.docs) { try { await processar(doc, agora); } catch (e) { console.error('lembrete', doc.id, e); } }
});

/* ---------- Leitura do plano alimentar por IA (Claude API) ---------- */
const {defineSecret} = require('firebase-functions/params');
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const IA_MODELO = 'claude-sonnet-5-5';
const IA_LIMITE_DIA = 5;
const IA_INSTRUCOES = `Você transcreve planos alimentares prescritos por nutricionistas para o app CheckFit.
Regras obrigatórias:
- Transcreva fielmente o que está no documento. Não invente refeições, alimentos, quantidades nem horários.
- Não dê orientação nutricional, não altere quantidades e não sugira alimentos que não estejam no plano.
- Cada refeição tem uma ou mais opções (ex.: "Opção 1", "Opção 2"). Se o plano não separa opções, use uma opção só chamada "Plano".
- CARDÁPIO SEMANAL (tabela com um cardápio diferente para cada dia da semana): cada refeição (café, almoço, lanche, jantar…) vira UMA refeição, e cada dia vira uma opção dessa refeição, com o rótulo do dia ("Segunda", "Terça"…). Não crie uma refeição por dia.
- Itens combinados com "+" são itens separados (ex.: "180 g frango + 200 g arroz" = dois itens).
- Listas de substituições gerais (ex.: "proteínas: troque frango por peixe 1:1") viram escolhas extras dos itens correspondentes, quando der para associar; se não der, resuma em "dica" da refeição.
- Dentro de cada opção, cada item é um grupo de alimentos. As substituições/equivalentes que o plano permite para aquele item ficam como escolhas do mesmo item, na ordem do documento (a principal primeiro).
- Quantidades exatamente como escritas (ex.: "2 colheres de sopa", "150 g", "1 unidade média"). Líquidos (água, leite, sucos) em ml.
- kcal: estimativa aproximada para a quantidade indicada, com base em tabelas como a TACO. Se não der para estimar, use 0.
- Horário no formato HH:MM quando o plano informar; se não informar, deixe vazio.
- Orientações gerais da refeição (ex.: "beber 500 ml de água ao acordar") vão em "dica".
- Água diária em ml, se o plano informar.
- "duvidas": no máximo 5 itens, só o que pode mudar o que a pessoa vai comer (quantidade ilegível, substituição confusa, página que parece faltar). Frases curtas e simples, falando com o paciente. Não comente datas nem detalhes de formatação.
- Se o documento não for um plano alimentar, marque e_plano como false e não preencha refeições.
- Responda SEMPRE chamando a ferramenta salvar_plano, uma única vez, sem texto antes ou depois.`;
const IA_SCHEMA = {
  type: 'object',
  properties: {
    e_plano: {type: 'boolean'},
    nutri: {type: 'string', description: 'Nome e registro (CRN) do profissional, se aparecer'},
    data: {type: 'string', description: 'Data do plano, se aparecer'},
    agua_ml: {type: 'number'},
    refeicoes: {type: 'array', items: {type: 'object', properties: {
      nome: {type: 'string'}, horario: {type: 'string'}, dica: {type: 'string'},
      opcoes: {type: 'array', items: {type: 'object', properties: {
        rotulo: {type: 'string'},
        itens: {type: 'array', items: {type: 'object', properties: {
          escolhas: {type: 'array', items: {type: 'object', properties: {
            alimento: {type: 'string'}, quantidade: {type: 'string'}, kcal: {type: 'number'}
          }, required: ['alimento', 'quantidade', 'kcal']}}
        }, required: ['escolhas']}}
      }, required: ['rotulo', 'itens']}}
    }, required: ['nome', 'horario', 'opcoes']}},
    duvidas: {type: 'array', items: {type: 'string'}}
  },
  required: ['e_plano', 'refeicoes', 'duvidas']
};
const slug = (s, usados) => {
  let b = String(s || 'item').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16) || 'item', k = b, i = 2;
  while (usados.has(k)) k = b + (i++);
  usados.add(k); return k;
};
function iaParaPlano(r) {
  const ids = new Set(), corta = (s, n) => String(s || '').trim().slice(0, n);
  const meals = (r.refeicoes || []).map((m) => {
    const ks = new Set();
    const options = (m.opcoes || []).map((o) => ({
      label: corta(o.rotulo, 60) || 'Plano',
      items: (o.itens || []).map((it) => {
        const ch = (it.escolhas || []).filter((c) => c && c.alimento).map((c) => [corta(c.alimento, 80), corta(c.quantidade, 40), Math.max(0, Math.round(+c.kcal || 0))]);
        if (!ch.length) return null;
        if (/^[áa]gua\b/i.test(ch[0][0])) { // água entra no controle de água do app
          const q = ch[0][1].toLowerCase().replace(',', '.'), n = parseFloat(q);
          const ml = /\bl\b|litro/.test(q) && !/ml/.test(q) ? Math.round(n * 1000) : Math.round(n);
          ch[0][1] = ch[0][1].replace(/\bg\b/, 'ml'); ch[0][2] = 0;
          if (ml > 0 && ml <= 3000 && !ks.has('agua')) { ks.add('agua'); return {k: 'agua', ch: [ch[0]], w: ml}; }
        }
        return {k: slug(ch[0][0], ks), ch};
      }).filter(Boolean)
    })).filter((o) => o.items.length);
    const h = /^\d{1,2}:\d{2}$/.test(m.horario || '') ? m.horario.padStart(5, '0') : '';
    return options.length ? {id: slug(m.nome, ids), time: h, name: corta(m.nome, 40) || 'Refeição', tip: corta(m.dica, 300), options} : null;
  }).filter(Boolean);
  const p = {nutri: corta(r.nutri, 80), data: corta(r.data, 20), meals, fonte: 'ia'};
  if (r.agua_ml > 0 && r.agua_ml < 10000) p.agua = Math.round(r.agua_ml);
  return p;
}
const FICHA_INSTRUCOES = `Você transcreve fichas de treino de musculação passadas por professores/personal trainers para o app CheckFit.
Regras obrigatórias:
- Transcreva fielmente. Não invente exercícios, séries, repetições, cargas nem treinos.
- Não dê orientação de treino e não altere nada do que o professor escreveu.
- Cada treino (A, B, C… ou Treino 1, 2…) vira um item de "treinos", com letra, nome (grupos musculares, ex.: "Costas e bíceps") e exercícios na ordem da ficha.
- Séries como lista de blocos {qtd, reps}: "3x10-12" vira [{qtd:3, reps:"10–12"}]; "1x15 + 2x8" vira dois blocos. Use "–" em faixas. Tempo (ex.: prancha 1 min) vai em reps como "1 min".
- PERIODIZAÇÃO: se a ficha define as séries por SEMANA (ex.: "1ª semana: 3 séries de 11 a 13", "2ª semana: 3x13-15"…) valendo para todos os exercícios, preencha "semanas" (uma por semana, na ordem, com o texto original em txt e os blocos em series) e deixe "series" dos exercícios vazio.
- Sem periodização, se um exercício não tiver séries escritas, use [{qtd:3, reps:"conforme o professor"}] e registre uma dúvida.
- Data de início da ficha em data_inicio (AAAA-MM-DD), se aparecer.
- Abdominais e panturrilhas feitos "dia sim, dia não" (ou outra frequência) vão em "extras", com frequencia_dias (2 = dia sim, dia não) e as séries de cada exercício (uma observação geral como "OBS: 4x15" vale para os exercícios daquele bloco sem série própria).
- tipo: "multi" para multiarticulares (supinos, remadas, puxadas, agachamentos, leg press, desenvolvimentos, levantamentos), "mono" para os demais.
- Carga em kg só se estiver escrita. Descanso em segundos só se estiver escrito.
- Técnicas e detalhes que não cabem em séries/repetições (bi-set, tri-set, drop-set, rest-pause, pirâmide, cadência, % de carga, isometria, "até a falha", observações do professor) vão em "obs" do exercício, com as palavras da ficha. Em bi-set/tri-set, escreva em obs de cada exercício com qual ele é combinado.
- Cardio dentro da ficha (esteira, bike etc.) vira um exercício com a duração em reps (ex.: 1 x "20 min").
- Fichas escritas à mão, em tabela, em planilha ou em print de aplicativo: leia do mesmo jeito.
- "dias": só se a ficha disser em que dia da semana fazer cada treino.
- "duvidas": no máximo 5, curtas, falando com o aluno, só sobre o que muda o treino (série ilegível, exercício confuso, página que parece faltar).
- Se o documento não for uma ficha de treino, marque e_ficha como false.
- Responda SEMPRE chamando a ferramenta salvar_ficha, uma única vez, sem texto antes ou depois.`;
const FICHA_SCHEMA = {
  type: 'object',
  properties: {
    e_ficha: {type: 'boolean'},
    prof: {type: 'string', description: 'Nome do professor/personal, se aparecer'},
    objetivo: {type: 'string'},
    notas: {type: 'string', description: 'Orientações gerais da ficha'},
    aquecimento_series: {type: 'number'},
    data_inicio: {type: 'string'},
    semanas: {type: 'array', items: {type: 'object', properties: {txt: {type: 'string'}, series: {type: 'array', items: {type: 'object', properties: {qtd: {type: 'number'}, reps: {type: 'string'}}, required: ['qtd', 'reps']}}}, required: ['txt', 'series']}},
    extras: {type: 'array', items: {type: 'object', properties: {nome: {type: 'string'}, frequencia_dias: {type: 'number'}, exercicios: {type: 'array', items: {type: 'object', properties: {nome: {type: 'string'}, series: {type: 'array', items: {type: 'object', properties: {qtd: {type: 'number'}, reps: {type: 'string'}}, required: ['qtd', 'reps']}}}, required: ['nome', 'series']}}}, required: ['nome', 'exercicios']}},
    descanso_multi_seg: {type: 'number'}, descanso_mono_seg: {type: 'number'},
    dias: {type: 'array', items: {type: 'object', properties: {dia_semana: {type: 'string'}, treino: {type: 'string'}}, required: ['dia_semana', 'treino']}},
    treinos: {type: 'array', items: {type: 'object', properties: {
      letra: {type: 'string'}, nome: {type: 'string'}, preparacao: {type: 'string'},
      exercicios: {type: 'array', items: {type: 'object', properties: {
        nome: {type: 'string'}, tipo: {type: 'string', enum: ['multi', 'mono']},
        series: {type: 'array', items: {type: 'object', properties: {qtd: {type: 'number'}, reps: {type: 'string'}}, required: ['qtd', 'reps']}},
        carga_kg: {type: 'number'}, descanso_seg: {type: 'number'}, obs: {type: 'string'}
      }, required: ['nome', 'tipo']}}
    }, required: ['letra', 'nome', 'exercicios']}},
    duvidas: {type: 'array', items: {type: 'string'}}
  },
  required: ['e_ficha', 'treinos', 'duvidas']
};
const DIAS_SEM = {domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6};
function iaParaFicha(r) {
  const corta = (s, n) => String(s || '').trim().slice(0, n), ids = new Set();
  const blocos = (arr) => (arr || []).filter((b) => b && +b.qtd > 0).map((b) => [Math.min(20, Math.round(+b.qtd)), corta(b.reps, 30).replace(/(\d)\s*-\s*(\d)/g, '$1–$2') || '—']);
  const semanas = (r.semanas || []).map((w) => ({txt: corta(w.txt, 140), s: blocos(w.series)})).filter((w) => w.s.length);
  const fichas = (r.treinos || []).map((t, i) => {
    let id = corta(t.letra, 3).toUpperCase().replace(/[^A-Z0-9]/g, '') || String.fromCharCode(65 + i);
    while (ids.has(id)) id += '2';
    ids.add(id);
    const ex = (t.exercicios || []).filter((e) => e && e.nome).map((e) => {
      const s = blocos(e.series);
      const o = {n: corta(e.nome, 70), t: e.tipo === 'multi' ? 'multi' : 'mono'};
      if (s.length) o.s = s; else if (!semanas.length) o.s = [[3, 'conforme o professor']];
      if (+e.carga_kg > 0) o.c = Math.round(+e.carga_kg * 2) / 2;
      if (+e.descanso_seg > 0 && +e.descanso_seg <= 600) o.desc = Math.round(+e.descanso_seg);
      if (corta(e.obs, 140)) o.obs = corta(e.obs, 140);
      return o;
    });
    return ex.length ? {id, nome: corta(t.nome, 50) || 'Treino ' + id, prep: corta(t.preparacao, 160), ex} : null;
  }).filter(Boolean);
  const T = {prof: corta(r.prof, 60), objetivo: corta(r.objetivo, 40), notas: corta(r.notas, 500), aquec: Math.max(0, Math.min(3, Math.round(+r.aquecimento_series || 0))),
    desc: {multi: +r.descanso_multi_seg > 0 ? Math.round(+r.descanso_multi_seg) : 90, mono: +r.descanso_mono_seg > 0 ? Math.round(+r.descanso_mono_seg) : 60}, fichas, fonte: 'ia'};
  if (semanas.length) T.semanas = semanas;
  if (/^\d{4}-\d{2}-\d{2}$/.test(r.data_inicio || '')) T.inicio = r.data_inicio;
  const xids = new Set();
  const extras = (r.extras || []).map((x) => {
    const ex = (x.exercicios || []).filter((e) => e && e.nome).map((e) => { const b = blocos(e.series); return {n: corta(e.nome, 70), t: 'mono', s: b.length ? b : [[3, 'conforme o professor']]}; });
    return ex.length ? {id: slug(x.nome, xids), nome: corta(x.nome, 40) || 'Extra', freq: Math.max(1, Math.min(7, Math.round(+x.frequencia_dias || 2))), ex} : null;
  }).filter(Boolean);
  if (extras.length) T.extras = extras;
  const ag = {};
  (r.dias || []).forEach((d) => { const k = String(d.dia_semana || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/-?feira/, '').trim(), n = DIAS_SEM[k], f = fichas.find((x) => x.id === String(d.treino || '').toUpperCase().replace(/[^A-Z0-9]/g, '')); if (n != null && f) ag[n] = f.id; });
  if (Object.keys(ag).length) T.agenda = ag;
  return T;
}
exports.lerPlano = onCall({secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 540, memory: '512MiB'}, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const arqs = (req.data && req.data.arquivos) || [];
  if (!Array.isArray(arqs) || !arqs.length || arqs.length > 6) throw new HttpsError('invalid-argument', 'Envie de 1 a 6 imagens, ou 1 PDF.');
  let total = 0;
  const conteudo = arqs.map((a) => {
    const tipo = String(a.tipo || ''), dados = String(a.dados || '');
    total += dados.length;
    if (tipo === 'application/pdf') return {type: 'document', source: {type: 'base64', media_type: 'application/pdf', data: dados}};
    if (/^image\/(jpeg|png|webp|gif)$/.test(tipo)) return {type: 'image', source: {type: 'base64', media_type: tipo, data: dados}};
    throw new HttpsError('invalid-argument', 'Formato não aceito. Use foto (JPG/PNG) ou PDF.');
  });
  if (total > 14 * 1024 * 1024) throw new HttpsError('invalid-argument', 'Arquivo grande demais. Envie fotos menores ou um PDF de até 10 MB.');
  // limite diário por pessoa
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), usoRef = db.doc(`iaUso/${uid}`);
  const uso = await db.runTransaction(async (t) => {
    const s = await t.get(usoRef), d = s.exists ? s.data() : {};
    const n = d.dia === hoje ? (d.n || 0) : 0;
    if (n >= IA_LIMITE_DIA) return -1;
    t.set(usoRef, {dia: hoje, n: n + 1, total: (d.total || 0) + 1, ultimo: Date.now()}, {merge: true});
    return n + 1;
  });
  if (uso < 0) throw new HttpsError('resource-exhausted', `Você já enviou ${IA_LIMITE_DIA} planos hoje. Tente de novo amanhã ou fale com o suporte.`);
  const ficha = req.data && req.data.tipo === 'ficha', ferramenta = ficha ? 'salvar_ficha' : 'salvar_plano';
  conteudo.push({type: 'text', text: ficha ? 'Transcreva esta ficha de treino chamando a ferramenta salvar_ficha.' : 'Transcreva este plano alimentar chamando a ferramenta salvar_plano.'});
  let resp;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
      body: JSON.stringify({model: IA_MODELO, max_tokens: 32000, system: ficha ? FICHA_INSTRUCOES : IA_INSTRUCOES,
        tools: [ficha ? {name: 'salvar_ficha', description: 'Salva a ficha de treino transcrita.', input_schema: FICHA_SCHEMA} : {name: 'salvar_plano', description: 'Salva o plano alimentar transcrito.', input_schema: IA_SCHEMA}],
        tool_choice: {type: 'auto'},
        messages: [{role: 'user', content: conteudo}]})
    });
    resp = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('IA erro', r.status, JSON.stringify(resp).slice(0, 500)); const t = (resp.error && resp.error.type) || '', m = String((resp.error && resp.error.message) || '').replace(/sk-[\w-]+/g, '').slice(0, 140); throw new Error('api ' + r.status + (t ? ' ' + t : '') + (m ? ': ' + m : '')); }
  } catch (e) {
    const cod = String((e && e.message) || 'rede').replace(/[^\w .:,'()/-]/g, '').slice(0, 200);
    console.error('IA falhou', cod);
    await usoRef.set({n: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {});
    throw new HttpsError('unavailable', 'Não consegui ler o plano agora. Tente de novo em alguns minutos. (código: ' + cod + ')');
  }
  const uso_ = resp.usage || {};
  await usoRef.set({tokensEntrada: admin.firestore.FieldValue.increment(uso_.input_tokens || 0), tokensSaida: admin.firestore.FieldValue.increment(uso_.output_tokens || 0)}, {merge: true}).catch(() => {});
  if (resp.stop_reason === 'max_tokens') { console.error('IA max_tokens', JSON.stringify(uso_)); return {ok: false, motivo: 'grande', duvidas: [], restantes: IA_LIMITE_DIA - uso}; }
  const bloco = (resp.content || []).find((c) => c.type === 'tool_use' && c.name === ferramenta);
  let r = bloco && bloco.input;
  if (!r) { // o modelo respondeu em texto: tenta achar o JSON
    const txt = (resp.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const i = txt.indexOf('{'), j = txt.lastIndexOf('}');
    if (i >= 0 && j > i) { try { r = JSON.parse(txt.slice(i, j + 1)); } catch (e) { console.error('IA texto sem JSON', txt.slice(0, 300)); } }
  }
  if (!r) throw new HttpsError('internal', 'Não consegui entender o documento. Tente uma foto mais nítida.');
  const duv = (r.duvidas || []).slice(0, 6).map((d) => String(d).slice(0, 200));
  if (ficha) {
    if (r.e_ficha === false) return {ok: false, motivo: 'nao-ficha', duvidas: duv, restantes: IA_LIMITE_DIA - uso};
    const treino = iaParaFicha(r);
    if (!treino.fichas.length) return {ok: false, motivo: 'vazio', duvidas: duv, restantes: IA_LIMITE_DIA - uso};
    return {ok: true, treino, duvidas: duv, restantes: IA_LIMITE_DIA - uso};
  }
  if (r.e_plano === false) return {ok: false, motivo: 'nao-plano', duvidas: r.duvidas || [], restantes: IA_LIMITE_DIA - uso};
  const plano = iaParaPlano(r);
  if (!plano.meals.length) return {ok: false, motivo: 'vazio', duvidas: r.duvidas || [], restantes: IA_LIMITE_DIA - uso};
  return {ok: true, plano, duvidas: (r.duvidas || []).slice(0, 6).map((d) => String(d).slice(0, 200)), restantes: IA_LIMITE_DIA - uso};
});

/* ---------- Grupos: avisa os participantes quando sai um desafio novo ---------- */
exports.avisarDesafio = onCall(async (req) => {
  const uid = req.auth && req.auth.uid, gid = String((req.data && req.data.gid) || ''), did = String((req.data && req.data.did) || '');
  if (!uid || !gid || !did) throw new HttpsError('invalid-argument', 'Dados incompletos.');
  const g = await db.doc(`grupos/${gid}`).get();
  if (!g.exists || g.data().admin !== uid) throw new HttpsError('permission-denied', 'Só quem administra o grupo pode avisar.');
  const d = await db.doc(`grupos/${gid}/desafios/${did}`).get();
  if (!d.exists) throw new HttpsError('not-found', 'Desafio não encontrado.');
  if (d.data().avisado) return {enviados: 0};
  await d.ref.update({avisado: Date.now()});
  const G = g.data(), D = d.data();
  let enviados = 0;
  for (const m of (G.membros || []).filter((x) => x !== uid).slice(0, 100)) {
    const s = await db.doc(`lembretes/${m}`).get();
    if (!s.exists) continue;
    const L = s.data();
    if (!L.ativo || !(L.tokens || []).length) continue;
    enviados += await enviar(m, L, {titulo: '🏆 Novo desafio em ' + String(G.nome || 'seu grupo').slice(0, 40), corpo: String(D.titulo || 'Desafio').slice(0, 60) + ' · toque para participar', tag: 'grp-' + did, url: SITE + '?g=' + (G.codigo || '')}) || 0;
  }
  return {enviados};
});

/* ---------- Estimativa de calorias por IA (comida fora do plano): descrição, peso e foto opcional ---------- */
const EST_MODELO = 'claude-haiku-5-5';
const EST_LIMITE_DIA = 15;
const EST_INSTRUCOES = `Você estima calorias de refeições para o app CheckFit, usado por brasileiros que seguem uma dieta e às vezes comem algo fora do plano.
Regras:
- Separe a refeição em itens (ex.: "maniçoba", "arroz branco", "farinha d'água"). No máximo 10 itens.
- Para cada item, informe a porção em palavras simples (ex.: "1 prato fundo", "2 unidades médias", "copo de 500 ml"), os gramas (ou ml) e as calorias dessa porção.
- Se a pessoa informou peso ou tamanho, use isso como prioridade. Se mandou foto, estime a porção pela foto (use prato, talheres, copo e mão como referência). Se não há peso nem foto, use uma porção típica e diga qual porção considerou.
- Use como base a tabela TACO e porções típicas brasileiras. Conheça comidas regionais (ex.: do Pará: açaí com farinha, maniçoba, tacacá, vatapá, pato no tucupi, caruru, tapioca, X-caboquinho, unha de caranguejo; e de outras regiões), comida de rua, lanchonete e restaurante por quilo. Para redes de fast food, use os valores divulgados pela rede quando souber.
- Considere o preparo: fritura, óleo, manteiga, molhos, queijo, açúcar em bebidas e sobremesas. Na dúvida sobre o preparo, use o mais comum no Brasil e diga isso na observação.
- Proteína, carboidrato e gordura em gramas, aproximados.
- confianca: "alta" quando há peso ou foto clara de um alimento simples; "media" no geral; "baixa" quando a descrição é vaga ou o prato tem muitos ingredientes escondidos.
- observacao: uma frase curta e simples dizendo o que você considerou (ex.: "Considerei açaí sem açúcar e 3 colheres de farinha.").
- dica: no máximo uma pergunta curta que deixaria a estimativa mais certa (ex.: "O açaí tinha açúcar ou granola?"). Se não precisar, deixe vazio.
- Não dê sermão, não julgue a escolha e não dê orientação nutricional. Apenas estime.
- Se a foto ou o texto não forem comida ou bebida, marque e_comida como false.
- Responda SEMPRE chamando a ferramenta salvar_estimativa, uma única vez.`;
const EST_SCHEMA = {
  type: 'object',
  properties: {
    e_comida: {type: 'boolean'},
    itens: {type: 'array', items: {type: 'object', properties: {
      nome: {type: 'string'}, porcao: {type: 'string'}, gramas: {type: 'number'}, kcal: {type: 'number'},
      proteina_g: {type: 'number'}, carbo_g: {type: 'number'}, gordura_g: {type: 'number'}}, required: ['nome', 'porcao', 'kcal']}},
    confianca: {type: 'string', enum: ['alta', 'media', 'baixa']},
    observacao: {type: 'string'},
    dica: {type: 'string'}
  },
  required: ['e_comida', 'itens', 'confianca']
};
exports.estimarRefeicao = onCall({secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 90, memory: '256MiB'}, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const d = req.data || {}, desc = String(d.descricao || '').trim().slice(0, 600), peso = String(d.peso || '').trim().slice(0, 80), foto = d.foto;
  if (!desc && !foto) throw new HttpsError('invalid-argument', 'Descreva o que comeu ou mande uma foto.');
  const conteudo = [];
  if (foto) {
    const tipo = String(foto.tipo || ''), dados = String(foto.dados || '');
    if (!/^image\/(jpeg|png|webp)$/.test(tipo) || !dados) throw new HttpsError('invalid-argument', 'Foto em formato não aceito. Tente tirar de novo.');
    if (dados.length > 4 * 1024 * 1024) throw new HttpsError('invalid-argument', 'Foto grande demais. Tente de novo.');
    conteudo.push({type: 'image', source: {type: 'base64', media_type: tipo, data: dados}});
  }
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), usoRef = db.doc(`iaUso/${uid}`);
  const uso = await db.runTransaction(async (t) => {
    const s = await t.get(usoRef), u = s.exists ? s.data() : {};
    const n = u.estDia === hoje ? (u.estN || 0) : 0;
    if (n >= EST_LIMITE_DIA) return -1;
    t.set(usoRef, {estDia: hoje, estN: n + 1, estTotal: (u.estTotal || 0) + 1, estUltimo: Date.now()}, {merge: true});
    return n + 1;
  });
  if (uso < 0) throw new HttpsError('resource-exhausted', `Você já fez ${EST_LIMITE_DIA} estimativas hoje. Amanhã libera de novo. Enquanto isso, use a busca na tabela TACO.`);
  const ref = String(d.refeicao || '').slice(0, 40);
  conteudo.push({type: 'text', text: `Estime as calorias${ref ? ' desta refeição (' + ref + ')' : ''}.\nO que a pessoa comeu: ${desc || '(veja a foto)'}\nPeso ou tamanho informado: ${peso || 'não informado'}`});
  let resp;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
      body: JSON.stringify({model: EST_MODELO, max_tokens: 4000, system: EST_INSTRUCOES,
        tools: [{name: 'salvar_estimativa', description: 'Salva a estimativa de calorias da refeição.', input_schema: EST_SCHEMA}],
        tool_choice: {type: 'auto'}, messages: [{role: 'user', content: conteudo}]})
    });
    resp = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('EST erro', r.status, JSON.stringify(resp).slice(0, 400)); throw new Error('api ' + r.status + ' ' + ((resp.error && resp.error.type) || '')); }
  } catch (e) {
    console.error('EST falhou', String((e && e.message) || e).slice(0, 200));
    await usoRef.set({estN: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {});
    throw new HttpsError('unavailable', 'Não consegui estimar agora. Tente de novo em alguns minutos.');
  }
  const u_ = resp.usage || {};
  await usoRef.set({estTokE: admin.firestore.FieldValue.increment(u_.input_tokens || 0), estTokS: admin.firestore.FieldValue.increment(u_.output_tokens || 0)}, {merge: true}).catch(() => {});
  const bloco = (resp.content || []).find((c) => c.type === 'tool_use' && c.name === 'salvar_estimativa');
  let r = bloco && bloco.input;
  if (!r) { const txt = (resp.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), i = txt.indexOf('{'), j = txt.lastIndexOf('}'); if (i >= 0 && j > i) { try { r = JSON.parse(txt.slice(i, j + 1)); } catch (e) {} } }
  if (!r) throw new HttpsError('internal', 'Não consegui entender a resposta. Tente descrever de outro jeito.');
  const restantes = EST_LIMITE_DIA - uso;
  if (r.e_comida === false) return {ok: false, motivo: 'nao-comida', restantes};
  const num = (v, max) => { const n = Math.round(+v || 0); return Math.max(0, Math.min(max, n)); };
  const itens = (r.itens || []).slice(0, 10).map((x) => ({nome: String(x.nome || '').trim().slice(0, 60), porcao: String(x.porcao || '').trim().slice(0, 60), g: num(x.gramas, 5000), kcal: num(x.kcal, 5000),
    p: num(x.proteina_g, 500), c: num(x.carbo_g, 1000), gd: num(x.gordura_g, 500)})).filter((x) => x.nome);
  if (!itens.length) return {ok: false, motivo: 'vazio', restantes};
  return {ok: true, itens, confianca: ['alta', 'media', 'baixa'].includes(r.confianca) ? r.confianca : 'media', obs: String(r.observacao || '').slice(0, 220), dica: String(r.dica || '').slice(0, 160), restantes};
});


/* ---------- Bioimpedância pela foto: lê o relatório da balança ou do exame ---------- */
const BIO_MODELO = 'claude-sonnet-5-5';
const BIO_LIMITE_DIA = 6;
const BIO_INSTRUCOES = `Você lê relatórios de composição corporal (bioimpedância) para o app CheckFit: prints de aplicativos de balança (Fitdays, Zepp, Mi Fit, OKOK, Relaxmedic, Multilaser, Omron, Tanita, Renpho e outros) e exames como InBody.
Regras:
- Copie SOMENTE números que estão escritos no relatório. Nunca calcule, estime ou complete o que não aparece. Campo que não aparece fica de fora.
- Ignore e NÃO devolva dados pessoais: nome, idade, altura, sexo, telefone, documento ou código do usuário.
- Se houver várias medições (histórico), use a mais recente ou a principal do relatório.
- Peso em libras (lb): converta para kg (divida por 2,2046). Em kg: copie.
- Gordura corporal: o percentual vai em gordura_pct e a massa em kg em gordura_kg. Se o relatório chama "Gordura corporal 32,1 kg" e "Taxa de gordura 34%", são os dois.
- "Peso livre de gordura", "Massa magra", "Fat-free mass", "FFM" e "Massa corporal magra" vão em massa_magra_kg.
- "Músculo", "Massa muscular", "Muscle mass", "Massa muscular macia" e "Soft lean mass" vão em musculo_kg. "Músculo esquelético" e "Skeletal muscle" vão em musculo_esq_kg (ou musculo_esq_pct, se só houver percentual).
- Água: em kg ou litros vai em agua_kg; se só houver percentual, agua_pct. Proteína: kg em proteina_kg; só percentual em proteina_pct.
- "Massa óssea", "Bone mass", "Minerais" e "Mineral" vão em minerais_kg.
- "Taxa metabólica basal", "TMB", "BMR", "Metabolismo basal" em kcal vão em tmb_kcal.
- "Gordura visceral", "Grau de gordura visceral", "Visceral fat (level)" vão em visceral (o número do nível).
- "Idade do corpo", "Idade metabólica", "Body age", "Metabolic age" vão em idade_metabolica.
- "Gordura subcutânea" (%) vai em gordura_subcut_pct. "SMI" ou "Índice de músculo esquelético" vai em smi. "Pontuação corporal" ou "Body score" (0 a 100) vai em pontuacao.
- Análise por segmento: braço esquerdo (bE), braço direito (bD), tronco (tr), perna esquerda (pE), perna direita (pD). Use as legendas do relatório (L, Esq., Left = esquerdo; R, Dir., Right = direito), não a posição no desenho. Para cada segmento de gordura e de músculo copie o valor em kg e o percentual que aparece ao lado (pode ser maior que 100%, copie como está).
- Impedância (Ω ou ohm): uma linha por frequência em kHz (ex.: 20 e 100; ou 5, 50, 250 e 500), com o valor de cada segmento. RA = braço direito, LA = braço esquerdo, TR = tronco, RL = perna direita, LL = perna esquerda.
- data: a data da medição no formato AAAA-MM-DD, se aparecer. Se não aparecer, deixe vazio.
- Use ponto como separador decimal nos números.
- Se a imagem não for um relatório de composição corporal ou balança, marque e_relatorio como false.
- Responda SEMPRE chamando a ferramenta salvar_bio, uma única vez.`;
const BIO_SEGS = ['bE', 'bD', 'tr', 'pE', 'pD'];
const bioSegSchema = {type: 'object', properties: Object.fromEntries(BIO_SEGS.map((k) => [k, {type: 'object', properties: {kg: {type: 'number'}, pct: {type: 'number'}}}]))};
const BIO_SCHEMA = {
  type: 'object',
  properties: {
    e_relatorio: {type: 'boolean'}, data: {type: 'string'},
    peso_kg: {type: 'number'}, gordura_pct: {type: 'number'}, gordura_kg: {type: 'number'}, massa_magra_kg: {type: 'number'},
    musculo_kg: {type: 'number'}, musculo_esq_kg: {type: 'number'}, musculo_esq_pct: {type: 'number'},
    agua_kg: {type: 'number'}, agua_pct: {type: 'number'}, proteina_kg: {type: 'number'}, proteina_pct: {type: 'number'},
    minerais_kg: {type: 'number'}, tmb_kcal: {type: 'number'}, visceral: {type: 'number'}, idade_metabolica: {type: 'number'},
    gordura_subcut_pct: {type: 'number'}, smi: {type: 'number'}, pontuacao: {type: 'number'},
    seg_gordura: bioSegSchema, seg_musculo: bioSegSchema,
    impedancia: {type: 'array', items: {type: 'object', properties: {freq_khz: {type: 'number'}, bE: {type: 'number'}, bD: {type: 'number'}, tr: {type: 'number'}, pE: {type: 'number'}, pD: {type: 'number'}}, required: ['freq_khz']}}
  },
  required: ['e_relatorio']
};
exports.lerBio = onCall({secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120, memory: '512MiB'}, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const fotos = Array.isArray((req.data || {}).fotos) ? req.data.fotos.slice(0, 3) : [];
  if (!fotos.length) throw new HttpsError('invalid-argument', 'Mande o print do relatório da balança.');
  const conteudo = [];
  for (const f of fotos) {
    const tipo = String((f && f.tipo) || ''), dados = String((f && f.dados) || '');
    if (!/^image\/(jpeg|png|webp)$/.test(tipo) || !dados) throw new HttpsError('invalid-argument', 'Imagem em formato não aceito. Tente de novo.');
    if (dados.length > 4 * 1024 * 1024) throw new HttpsError('invalid-argument', 'Imagem grande demais. Tente de novo.');
    conteudo.push({type: 'image', source: {type: 'base64', media_type: tipo, data: dados}});
  }
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), usoRef = db.doc(`iaUso/${uid}`);
  const uso = await db.runTransaction(async (t) => {
    const s = await t.get(usoRef), u = s.exists ? s.data() : {};
    const n = u.bioDia === hoje ? (u.bioN || 0) : 0;
    if (n >= BIO_LIMITE_DIA) return -1;
    t.set(usoRef, {bioDia: hoje, bioN: n + 1, bioTotal: (u.bioTotal || 0) + 1, bioUltimo: Date.now()}, {merge: true});
    return n + 1;
  });
  if (uso < 0) throw new HttpsError('resource-exhausted', `Você já fez ${BIO_LIMITE_DIA} leituras hoje. Amanhã libera de novo. Enquanto isso, preencha à mão.`);
  conteudo.push({type: 'text', text: `Leia ${fotos.length > 1 ? 'estas imagens (são partes do mesmo relatório)' : 'este relatório'} e devolva os números.`});
  let resp;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
      body: JSON.stringify({model: BIO_MODELO, max_tokens: 3000, system: BIO_INSTRUCOES,
        tools: [{name: 'salvar_bio', description: 'Salva os números do relatório de bioimpedância.', input_schema: BIO_SCHEMA}],
        tool_choice: {type: 'auto'}, messages: [{role: 'user', content: conteudo}]})
    });
    resp = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('BIO erro', r.status, JSON.stringify(resp).slice(0, 500)); const t = (resp.error && resp.error.type) || '', m = String((resp.error && resp.error.message) || '').replace(/sk-[\w-]+/g, '').slice(0, 140); throw new Error('api ' + r.status + ' ' + t + ' ' + m); }
  } catch (e) {
    const cod = String((e && e.message) || 'rede').replace(/[^\w .:,'()/-]/g, '').slice(0, 200);
    console.error('BIO falhou', cod);
    await usoRef.set({bioN: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {});
    throw new HttpsError('unavailable', 'Não consegui ler agora. Tente de novo em alguns minutos. (código: ' + cod + ')');
  }
  const u_ = resp.usage || {};
  await usoRef.set({bioTokE: admin.firestore.FieldValue.increment(u_.input_tokens || 0), bioTokS: admin.firestore.FieldValue.increment(u_.output_tokens || 0)}, {merge: true}).catch(() => {});
  const bloco = (resp.content || []).find((c) => c.type === 'tool_use' && c.name === 'salvar_bio');
  let r = bloco && bloco.input;
  if (!r) { const txt = (resp.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), i = txt.indexOf('{'), j = txt.lastIndexOf('}'); if (i >= 0 && j > i) { try { r = JSON.parse(txt.slice(i, j + 1)); } catch (e) {} } }
  if (!r) console.error('BIO sem resposta', resp.stop_reason, JSON.stringify(resp.content || []).slice(0, 300));
  const restantes = BIO_LIMITE_DIA - uso;
  if (!r) throw new HttpsError('internal', 'Não consegui entender a leitura. Tente um print mais nítido.');
  if (r.e_relatorio === false) return {ok: false, motivo: 'nao-relatorio', restantes};
  // confere faixas plausíveis: o que estiver fora fica de fora
  const n = (v, lo, hi) => { const x = Math.round((+v) * 100) / 100; return isFinite(x) && x >= lo && x <= hi ? x : null; };
  const bio = {}, put = (k, v) => { if (v != null) bio[k] = v; };
  const peso = n(r.peso_kg, 20, 350);
  put('peso', peso); put('gord', n(r.gordura_pct, 2, 75)); put('mgord', n(r.gordura_kg, 1, 250)); put('mmagra', n(r.massa_magra_kg, 10, 200));
  put('mmusc', n(r.musculo_kg, 5, 180));
  put('mesq', n(r.musculo_esq_kg, 5, 120) != null ? n(r.musculo_esq_kg, 5, 120) : peso && n(r.musculo_esq_pct, 10, 80) ? Math.round(peso * r.musculo_esq_pct) / 100 : null);
  put('agua', n(r.agua_kg, 8, 150) != null ? n(r.agua_kg, 8, 150) : peso && n(r.agua_pct, 20, 80) ? Math.round(peso * r.agua_pct) / 100 : null);
  put('prot', n(r.proteina_kg, 1, 50) != null ? n(r.proteina_kg, 1, 50) : peso && n(r.proteina_pct, 5, 30) ? Math.round(peso * r.proteina_pct) / 100 : null);
  put('mine', n(r.minerais_kg, 0.5, 12)); put('tmb', n(r.tmb_kcal, 600, 5000)); put('visc', n(r.visceral, 1, 60)); put('imet', n(r.idade_metabolica, 10, 100));
  put('gsub', n(r.gordura_subcut_pct, 1, 70)); put('smi', n(r.smi, 3, 20)); put('pont', n(r.pontuacao, 1, 100));
  const seg = {};
  [['g', r.seg_gordura], ['m', r.seg_musculo]].forEach(([t, S]) => {
    if (!S) return;
    BIO_SEGS.forEach((k) => { const x = S[k] || {}, kg = n(x.kg, 0.1, 80), p = n(x.pct, 0.1, 999); if (kg != null || p != null) { seg[t] = seg[t] || {}; seg[t][k] = {}; if (kg != null) seg[t][k].kg = kg; if (p != null) seg[t][k].p = p; } });
  });
  if (Object.keys(seg).length) bio.seg = seg;
  const imp = {};
  (Array.isArray(r.impedancia) ? r.impedancia : []).slice(0, 6).forEach((x) => {
    const f = n(x.freq_khz, 1, 3000); if (f == null) return;
    BIO_SEGS.forEach((k) => { const v = n(x[k], 1, 2000); if (v != null) { imp[String(f)] = imp[String(f)] || {}; imp[String(f)][k] = v; } });
  });
  if (Object.keys(imp).length) bio.imp = imp;
  if (!Object.keys(bio).length) return {ok: false, motivo: 'vazio', restantes};
  const data = /^\d{4}-\d{2}-\d{2}$/.test(String(r.data || '')) ? r.data : '';
  return {ok: true, bio, data, restantes};
});

/* ---------- Proteína: estima os gramas de proteína de cada alimento do plano (uma vez; o app guarda o resultado) ---------- */
const PROT_MODELO = 'claude-haiku-5-5';
const PROT_LIMITE_DIA = 8;
const PROT_INSTRUCOES = `Você estima gramas de PROTEÍNA de alimentos para o app CheckFit, usado por brasileiros que seguem um plano alimentar.
Para cada item você recebe o nome e a quantidade (pode estar vazia). Devolva quantos gramas de proteína tem AQUELA quantidade.
Regras:
- Use a Tabela TACO (Unicamp) e rótulos de produtos comuns no Brasil. Ex.: frango grelhado tem cerca de 32 g de proteína a cada 100 g; ovo inteiro cerca de 6 g por unidade; Yopro 160 g tem 15 g (o de 250 g tem 25 g, a garrafinha 250 ml 15 g); whey: cerca de 24 g por dose de 30 g.
- Medidas caseiras: colher de sopa cheia de arroz ≈ 25 g; concha de feijão ≈ 90 g; filé ou bife médio ≈ 100 g; pedaço médio de carne ≈ 80 a 100 g; fatia de pão de forma ≈ 25 g; fatia de queijo ≈ 20 g; pote de iogurte ≈ 170 g.
- Sem quantidade: considere uma porção comum para um adulto.
- Água, café ou chá sem leite, temperos, adoçante e óleo têm 0.
- Arredonde para uma casa decimal. Não invente itens; responda um valor para cada índice recebido.
- Responda SEMPRE chamando a ferramenta salvar_proteina uma única vez.`;
const PROT_SCHEMA = {type: 'object', properties: {itens: {type: 'array', items: {type: 'object', properties: {i: {type: 'integer'}, g: {type: 'number'}}, required: ['i', 'g']}}}, required: ['itens']};
exports.estimarProteina = onCall({secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120, memory: '256MiB'}, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const lista = Array.isArray((req.data || {}).itens) ? req.data.itens.slice(0, 150) : [];
  const itens = lista.map((x) => ({n: String((x && x.n) || '').trim().slice(0, 120), q: String((x && x.q) || '').trim().slice(0, 60)})).filter((x) => x.n);
  if (!itens.length) return {ok: true, res: []};
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), usoRef = db.doc(`iaUso/${uid}`);
  const uso = await db.runTransaction(async (t) => {
    const s = await t.get(usoRef), u = s.exists ? s.data() : {};
    const n = u.protDia === hoje ? (u.protN || 0) : 0;
    if (n >= PROT_LIMITE_DIA) return -1;
    t.set(usoRef, {protDia: hoje, protN: n + 1, protTotal: (u.protTotal || 0) + 1}, {merge: true});
    return n + 1;
  });
  if (uso < 0) throw new HttpsError('resource-exhausted', 'Limite de cálculos de proteína de hoje atingido. Amanhã continua.');
  const texto = itens.map((x, i) => `${i}. ${x.n}${x.q ? ' — ' + x.q : ''}`).join('\n');
  let resp;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
      body: JSON.stringify({model: PROT_MODELO, max_tokens: 4000, system: PROT_INSTRUCOES,
        tools: [{name: 'salvar_proteina', description: 'Salva os gramas de proteína de cada item, pelo índice.', input_schema: PROT_SCHEMA}],
        tool_choice: {type: 'auto'}, messages: [{role: 'user', content: 'Itens (índice. nome — quantidade):\n' + texto}]})
    });
    resp = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('PROT erro', r.status, JSON.stringify(resp).slice(0, 400)); throw new Error('api ' + r.status); }
  } catch (e) {
    await usoRef.set({protN: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {});
    throw new HttpsError('unavailable', 'Não consegui calcular a proteína agora. Tento de novo mais tarde.');
  }
  const bloco = (resp.content || []).find((c) => c.type === 'tool_use' && c.name === 'salvar_proteina');
  let r = bloco && bloco.input;
  if (!r) { const txt = (resp.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), i = txt.indexOf('{'), j = txt.lastIndexOf('}'); if (i >= 0 && j > i) { try { r = JSON.parse(txt.slice(i, j + 1)); } catch (e) {} } }
  const res = ((r && r.itens) || []).map((x) => ({i: Math.round(+x.i), g: Math.round((+x.g) * 10) / 10})).filter((x) => x.i >= 0 && x.i < itens.length && isFinite(x.g) && x.g >= 0 && x.g <= 300);
  return {ok: true, res};
});

/* ---------- Assistente de treino: monta uma ficha semanal a partir do questionário (sugestão, no formato da ficha do app) ---------- */
const GERA_MODELO = 'claude-sonnet-5-5';
const GERA_LIMITE_MES = 5;
const PRO_IA_LIMITE_MES = 80;
/* confere se quem chama é o profissional dono do código e se ele está ativo */
async function proConfere(req, cod) {
  const email = req.auth && req.auth.token && req.auth.token.email, k = String(cod || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
  if (!email || !k) throw new HttpsError('permission-denied', 'Entre no painel com a conta do profissional.');
  const [a, p] = await Promise.all([db.doc('proAcesso/' + email).get(), db.doc('pros/' + k).get()]);
  if (!a.exists || !(a.data().cods || []).includes(k) || !p.exists || p.data().ativo === false) throw new HttpsError('permission-denied', 'Este painel não tem acesso a esse código.');
  return {cod: k, ...p.data()};
}
const GERA_INSTRUCOES = `Você é o assistente de treino do app CheckFit e monta uma SUGESTÃO de treino semanal de musculação para quem treina sem personal, a partir de um questionário.
Siga as diretrizes do ACSM e boas práticas de academia no Brasil:
- Divisão conforme os dias: 2 dias = corpo inteiro A/B; 3 dias = corpo inteiro A/B/C (iniciante) ou ABC (intermediário/avançado); 4 dias = AB superior/inferior duas vezes ou ABCD; 5 ou 6 dias = ABC repetido ou ABCDE. Cada letra é um item de "treinos", com nome dos grupos (ex.: "Peito, ombros e tríceps").
- Iniciante: exercícios simples e seguros, muitas máquinas, 2 a 3 séries de 10 a 15 repetições, sem técnicas avançadas. Intermediário: 3 a 4 séries de 8 a 12. Avançado: 3 a 4 séries de 6 a 12, pode ter 1 técnica simples em "obs".
- Objetivo: ganhar massa = volume moderado/alto, 8 a 12 reps; emagrecer = musculação completa + um exercício de cardio no fim de cada treino (ex.: "Esteira — caminhada inclinada" 1 série de "20 min"); força = mais séries de 4 a 6 reps nos multiarticulares (só se não for iniciante); condicionamento = circuitos simples, 12 a 15 reps, descanso curto; saúde = corpo inteiro, moderado.
- Respeite o tempo por treino: conte cerca de 2,5 minutos por série (com descanso) mais 8 minutos de aquecimento. Não passe do tempo.
- Use só o que existe no local informado: academia completa; academia de prédio/condomínio (halteres, alguns aparelhos, polia simples, banco); em casa com halteres (halteres, banco ou cadeira, elástico); peso do corpo (sem equipamento).
- Limitações e lesões: evite movimentos que sobrecarregam a região (ex.: ombro = sem desenvolvimento atrás da nuca e sem mergulho; joelho = sem agachamento profundo nem saltos, prefira amplitude controlada e máquinas; coluna = sem levantamento terra, sem bom-dia e sem agachamento livre com barra; prefira apoio e máquinas). Em "obs" do exercício, dê um cuidado curto quando fizer sentido.
- Nunca use exercícios que a pessoa disse que não gosta ou não pode fazer. Dê prioridade aos grupos que ela escolheu (um exercício a mais para eles).
- Use nomes comuns nas academias do Brasil: Supino reto com barra, Supino inclinado com halteres, Crucifixo na máquina, Puxada frontal, Remada baixa, Remada curvada com halteres, Desenvolvimento com halteres, Elevação lateral, Rosca direta, Rosca martelo, Tríceps na polia (corda), Tríceps francês, Leg press 45°, Agachamento livre, Agachamento no Smith, Cadeira extensora, Mesa flexora, Cadeira abdutora, Elevação pélvica, Stiff com halteres, Panturrilha em pé, Abdominal supra, Prancha.
- tipo: "multi" para multiarticulares (supinos, remadas, puxadas, agachamentos, leg press, desenvolvimento, stiff, elevação pélvica) e "mono" para o resto. descanso_multi_seg entre 60 e 120 e descanso_mono_seg entre 45 e 75 (menos para condicionamento).
- series: lista de blocos {qtd, reps}, ex.: [{qtd: 3, reps: "10-12"}]. Prancha e cardio usam tempo em reps (ex.: "30 s", "20 min").
- preparacao de cada treino: aquecimento curto (ex.: "5 min de bicicleta leve + 1 série leve do primeiro exercício").
- dias: distribua os treinos pelos dias da semana com descanso entre eles quando possível (ex.: 3 dias = segunda, quarta e sexta).
- notas: 2 ou 3 frases sobre como progredir (ex.: "Quando conseguir fazer todas as repetições com folga, aumente um pouco a carga") e terminando com "Este é um treino sugerido. Se puder, revise com um profissional de Educação Física.".
- objetivo: o objetivo em poucas palavras. prof: "CheckFit (IA)". e_ficha: true.
- duvidas: até 3 dicas curtas e úteis para a pessoa (ex.: "Comece com cargas leves na primeira semana para aprender os movimentos.").
- Responda SEMPRE chamando a ferramenta salvar_ficha uma única vez.`;
exports.gerarTreino = onCall({secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 300, memory: '512MiB'}, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const d = req.data || {}, r = d.r || {}, p = d.perfil || {};
  const pro = d.cod ? await proConfere(req, d.cod) : null;
  const c = (v, n) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, n);
  const OBJ = {massa: 'ganhar massa muscular', emagrecer: 'emagrecer', forca: 'ganhar força', cond: 'melhorar o condicionamento', saude: 'saúde e bem-estar'};
  const EXP = {zero: 'iniciante (começando agora)', menos1: 'iniciante (menos de 1 ano)', mais1: 'intermediário/avançado (mais de 1 ano)'};
  const LOC = {academia: 'academia completa', predio: 'academia de prédio/condomínio', casa: 'em casa com halteres', corpo: 'só com o peso do corpo'};
  const PRI = {pernas: 'pernas e glúteos', superior: 'peito e braços', costas: 'costas', equilibrado: 'equilibrado (sem prioridade)'};
  const dias = Math.max(2, Math.min(6, Math.round(+r.dias || 3))), tempo = [30, 45, 60, 90].includes(+r.tempo) ? +r.tempo : 60;
  const lim = (Array.isArray(r.lim) ? r.lim : []).map((x) => c(x, 30)).filter(Boolean).slice(0, 6);
  const texto = [
    `Objetivo: ${OBJ[r.obj] || 'saúde e bem-estar'}`, `Experiência: ${EXP[r.exp] || EXP.zero}`, `Dias por semana: ${dias}`, `Tempo por treino: ${tempo} minutos`,
    `Local: ${LOC[r.local] || LOC.academia}`, `Limitações ou lesões: ${lim.length ? lim.join(', ') : 'nenhuma'}${c(r.limTxt, 120) ? ' — ' + c(r.limTxt, 120) : ''}`,
    `Prioridade: ${PRI[r.prio] || PRI.equilibrado}`, `Não gosta ou não pode fazer: ${c(r.evitar, 160) || 'nada informado'}`,
    `Sexo: ${p.sexo === 'F' ? 'feminino' : p.sexo === 'M' ? 'masculino' : 'não informado'}`, `Idade: ${+p.idade > 0 ? Math.round(+p.idade) : 'não informada'}`, `Peso: ${+p.peso > 0 ? Math.round(+p.peso) + ' kg' : 'não informado'}`,
    c(r.obs, 200) ? `Observação: ${c(r.obs, 200)}` : ''
  ].filter(Boolean).join('\n');
  const mes = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7), usoRef = db.doc(`iaUso/${uid}`), kM = pro ? 'proGenMes' : 'genMes', kN = pro ? 'proGenN' : 'genN', LIM = pro ? PRO_IA_LIMITE_MES : GERA_LIMITE_MES;
  const uso = await db.runTransaction(async (t) => {
    const s = await t.get(usoRef), u = s.exists ? s.data() : {};
    const n = u[kM] === mes ? (u[kN] || 0) : 0;
    if (n >= LIM) return -1;
    t.set(usoRef, {[kM]: mes, [kN]: n + 1, genTotal: (u.genTotal || 0) + 1}, {merge: true});
    return n + 1;
  });
  if (uso < 0) throw new HttpsError('resource-exhausted', `Limite de ${LIM} treinos criados com IA este mês atingido. No mês que vem libera de novo.`);
  let resp;
  try {
    const rr = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
      body: JSON.stringify({model: GERA_MODELO, max_tokens: 8000, system: GERA_INSTRUCOES + (pro ? '\n\nESTE TREINO É UM RASCUNHO PARA UM PROFISSIONAL DE EDUCAÇÃO FÍSICA REVISAR E ENVIAR AO ALUNO. Em "notas", escreva só a orientação de progressão, sem a frase de "treino sugerido". Em "duvidas", escreva até 3 pontos para o profissional conferir (ex.: carga inicial, adaptação para a limitação).' : ''),
        tools: [{name: 'salvar_ficha', description: 'Salva o treino semanal sugerido.', input_schema: FICHA_SCHEMA}],
        tool_choice: {type: 'auto'}, messages: [{role: 'user', content: 'Monte o treino para esta pessoa:\n' + texto}]})
    });
    resp = await rr.json().catch(() => ({}));
    if (!rr.ok) { console.error('GERA erro', rr.status, JSON.stringify(resp).slice(0, 400)); throw new Error('api ' + rr.status); }
  } catch (e) {
    await usoRef.set({[kN]: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {});
    throw new HttpsError('unavailable', 'Não consegui montar o treino agora. Tente de novo em alguns minutos.');
  }
  const bloco = (resp.content || []).find((x) => x.type === 'tool_use' && x.name === 'salvar_ficha');
  let out = bloco && bloco.input;
  if (!out) { const txt = (resp.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'), i = txt.indexOf('{'), j = txt.lastIndexOf('}'); if (i >= 0 && j > i) { try { out = JSON.parse(txt.slice(i, j + 1)); } catch (e) {} } }
  if (!out) { await usoRef.set({[kN]: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {}); throw new HttpsError('internal', 'Não consegui montar o treino. Tente de novo.'); }
  const treino = iaParaFicha(out);
  treino.prof = pro ? String(pro.nome || '').slice(0, 60) : 'CheckFit (IA)'; treino.fonte = pro ? 'pro-ia' : 'ia-gerado'; treino.gerado = {em: Date.now(), obj: c(r.obj, 12), dias, tempo, local: c(r.local, 12)};
  if (!treino.fichas.length) { await usoRef.set({[kN]: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {}); throw new HttpsError('internal', 'O treino veio vazio. Tente de novo.'); }
  return {ok: true, treino, duvidas: (out.duvidas || []).map((x) => c(x, 160)).filter(Boolean).slice(0, 3), restantes: LIM - uso};
});


/* ---------- Rascunho de plano alimentar para a nutricionista revisar e enviar (só no painel do profissional) ---------- */
const PLANO_IA_INSTRUCOES = `Você ajuda nutricionistas a montar o RASCUNHO de um plano alimentar no formato do app CheckFit. A nutricionista vai revisar, ajustar e é a responsável pela prescrição.
Regras:
- Siga a meta de calorias informada pela nutricionista (tolerância de 5% na soma de cada opção do dia) e, se houver, a meta de proteína. Distribua as calorias entre as refeições de forma equilibrada para o número de refeições pedido.
- Use alimentos comuns no Brasil e, quando informado, da região (no Pará: açaí sem açúcar, farinha de mandioca com moderação, peixes como pescada, tambaqui e filhote, tapioca, frutas regionais). Respeite o orçamento e a rotina descritos.
- ALERGIAS, INTOLERÂNCIAS E RESTRIÇÕES SÃO OBRIGATÓRIAS: nunca use o alimento proibido nem derivados. Respeite também o que a pessoa não gosta.
- Quantidades em medidas caseiras e em gramas quando fizer sentido (ex.: "4 colheres de sopa (100 g)", "1 filé médio (120 g)", "1 concha média (90 g)"). Líquidos em ml.
- Cada refeição tem o número de opções pedido (rótulos "Opção 1", "Opção 2"…), com calorias parecidas entre si. Dentro de cada opção, cada item é um grupo de alimentos; dê 1 ou 2 substituições equivalentes como escolhas extras do mesmo item quando fizer sentido (ex.: arroz ou macarrão ou batata).
- kcal de cada escolha: estimativa pela Tabela TACO para a quantidade indicada.
- horario: use os horários informados; se não houver, sugira horários coerentes com a rotina.
- agua_ml: use o valor informado; se não houver, 35 ml por kg de peso (arredonde para 100 ml).
- dica: orientações curtas e práticas por refeição quando útil.
- nutri: o nome do profissional informado.
- duvidas: até 5 pontos para a NUTRICIONISTA conferir (ex.: "Confirmar se o paciente tolera lactose", "Opção 2 do almoço ficou com menos proteína").
- e_plano: true. Responda SEMPRE chamando a ferramenta salvar_plano uma única vez.`;
exports.gerarPlano = onCall({secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 540, memory: '512MiB'}, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre no painel primeiro.');
  const d = req.data || {}, r = d.r || {}, pro = await proConfere(req, d.cod);
  const c = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n), num = (v, lo, hi) => { const x = +v; return isFinite(x) && x >= lo && x <= hi ? Math.round(x) : 0; };
  const kcal = num(r.kcal, 800, 6000);
  if (!kcal) throw new HttpsError('invalid-argument', 'Informe a meta de calorias do plano.');
  const texto = [
    `Profissional: ${c(pro.nome, 60)}${pro.titulo ? ' · ' + c(pro.titulo, 60) : ''}`,
    `Objetivo: ${c(r.obj, 60) || 'não informado'}`, `Meta de calorias: ${kcal} kcal por dia`, num(r.prot, 20, 400) ? `Meta de proteína: ${num(r.prot, 20, 400)} g por dia` : '',
    `Sexo: ${r.sexo === 'F' ? 'feminino' : r.sexo === 'M' ? 'masculino' : 'não informado'}`, num(r.idade, 10, 110) ? `Idade: ${num(r.idade, 10, 110)}` : '', num(r.peso, 25, 350) ? `Peso: ${num(r.peso, 25, 350)} kg` : '', num(r.altura, 100, 230) ? `Altura: ${num(r.altura, 100, 230)} cm` : '',
    `Atividade física: ${c(r.ativ, 80) || 'não informada'}`, `Número de refeições: ${num(r.nref, 3, 8) || 5}`, `Opções por refeição: ${num(r.nop, 1, 3) || 2}`,
    c(r.horarios, 200) ? `Horários e rotina: ${c(r.horarios, 200)}` : '', num(r.agua, 500, 8000) ? `Água: ${num(r.agua, 500, 8000)} ml por dia` : '',
    `Alergias, intolerâncias e restrições: ${c(r.restr, 300) || 'nenhuma informada'}`, `Não gosta: ${c(r.naoGosta, 300) || 'nada informado'}`, `Preferências: ${c(r.pref, 300) || 'nenhuma'}`,
    c(r.regiao, 80) ? `Região: ${c(r.regiao, 80)}` : '', c(r.obs, 2000) ? `Anotações da nutricionista: ${c(r.obs, 2000)}` : ''
  ].filter(Boolean).join('\n');
  const mes = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7), usoRef = db.doc(`iaUso/${uid}`);
  const uso = await db.runTransaction(async (t) => {
    const s = await t.get(usoRef), u = s.exists ? s.data() : {};
    const n = u.planGenMes === mes ? (u.planGenN || 0) : 0;
    if (n >= PRO_IA_LIMITE_MES) return -1;
    t.set(usoRef, {planGenMes: mes, planGenN: n + 1}, {merge: true});
    return n + 1;
  });
  if (uso < 0) throw new HttpsError('resource-exhausted', `Limite de ${PRO_IA_LIMITE_MES} planos criados com IA este mês atingido.`);
  const volta = async (msg, cod) => { await usoRef.set({planGenN: admin.firestore.FieldValue.increment(-1)}, {merge: true}).catch(() => {}); throw new HttpsError(cod || 'unavailable', msg); };
  let resp;
  try {
    const rr = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
      body: JSON.stringify({model: IA_MODELO, max_tokens: 16000, system: PLANO_IA_INSTRUCOES,
        tools: [{name: 'salvar_plano', description: 'Salva o rascunho do plano alimentar.', input_schema: IA_SCHEMA}],
        tool_choice: {type: 'auto'}, messages: [{role: 'user', content: 'Monte o rascunho do plano com estes dados:\n' + texto}]})
    });
    resp = await rr.json().catch(() => ({}));
    if (!rr.ok) { console.error('PLANOIA erro', rr.status, JSON.stringify(resp).slice(0, 400)); throw new Error('api ' + rr.status); }
  } catch (e) { return volta('Não consegui montar o plano agora. Tente de novo em alguns minutos.'); }
  const bloco = (resp.content || []).find((x) => x.type === 'tool_use' && x.name === 'salvar_plano');
  let out = bloco && bloco.input;
  if (!out) { const txt = (resp.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'), i = txt.indexOf('{'), j = txt.lastIndexOf('}'); if (i >= 0 && j > i) { try { out = JSON.parse(txt.slice(i, j + 1)); } catch (e) {} } }
  if (!out) return volta('Não consegui montar o plano. Tente de novo.', 'internal');
  const plano = iaParaPlano(out);
  if (!plano.meals.length) return volta('O plano veio vazio. Tente de novo.', 'internal');
  plano.nutri = c(pro.nome, 60) + (pro.titulo ? ' · ' + c(pro.titulo, 60) : ''); plano.fonte = 'pro-ia'; plano.data = new Date(Date.now() - 3 * 3600e3).toLocaleDateString('pt-BR');
  return {ok: true, plano, duvidas: (out.duvidas || []).map((x) => c(x, 200)).filter(Boolean).slice(0, 5), restantes: PRO_IA_LIMITE_MES - uso};
});
