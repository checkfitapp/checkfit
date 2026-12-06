# CheckFit — contexto do projeto (para continuar em outra conversa)

Atualizado em 06/12/2026: versão 64 no teste.html; versão 63 no index.html.

## Quem sou e como trabalho
- **Quem:** Alexandre (pt-BR). Uso iPhone e não sou programador. Respostas em português, diretas, com passo a passo quando eu precisar mexer em algo.
- **Como atualizo o app:** subo os arquivos pelo GitHub (site, pelo celular). Sempre me entregue os arquivos prontos (`index.html`, `teste.html`, `regras-firebase.txt`, `functions/index.js`), sem trechos para eu colar.
- **Segurança:** nunca peça nem aceite a chave da Anthropic ou o JSON da conta de serviço do Firebase. Eu colo esses dados só nos Secrets do GitHub.
- **Prints:** antes de pedir, lembre de cobrir dados pessoais (CPF, endereço).

## O que é
O CheckFit é um app (PWA) de checklist diário de saúde: plano alimentar, água, peso, treinos (musculação com ficha e cardio), suplementos e remédios, medidas e bioimpedância, diário "Minha Jornada", desafios em grupo e notificações.
- **Público:** quem tem nutricionista/personal e quem quer montar o próprio plano. Também tem o modo "hábitos", para quem não tem dieta.
- **Modelo de cobrança:** assinatura mensal paga pelo usuário.
- **Liberação de acesso:** por enquanto é manual (o cliente fala comigo). O pagamento automático foi adiado de propósito.

## Onde está tudo
- **Site:** https://checkfitapp.com.br (publicado pelo GitHub Pages).
- **Código:** repositório GitHub `checkfitapp/checkfit`.
  - `index.html`: o app inteiro em um arquivo só (HTML, CSS e JS, cerca de 5.500 linhas).
  - `teste.html`: cópia idêntica, usada para testes.
  - `sw.js` e `manifest.webmanifest`: PWA e notificações.
  - `functions/index.js` e `functions/package.json`: servidor (Cloud Functions).
  - `.github/workflows/deploy-servidor.yaml`: publica o servidor sozinho a cada alteração em `functions/`. Secrets usados: `FIREBASE_SERVICE_ACCOUNT` e `ANTHROPIC_API_KEY`. A chave fica no Secret Manager.
- **Firebase:** projeto `dieta-alexandre`, plano Blaze.
  - Usa o SDK compat 10.12.2 (app, auth, firestore, messaging).
  - Persistência offline ligada.
  - As regras do Firestore são coladas à mão no console (arquivo `regras-firebase.txt`).
- **Contas e admins:** os e-mails de admin estão definidos nas regras do Firestore (`isAdmin()`).
- **IA para ler planos e fichas:** conta da Anthropic com créditos pré-pagos.

## Como o app é organizado (index.html)
- **Estado global:** `S` (`S.user`, `S.db` = `users/{uid}`, `S.days`, `S.prof`, `S.date`, `S.mode`, `S.tab`). Ação principal: `render()`.
- **Cliques:** passam por `data-act="..."` em um único `document.addEventListener('click')`. Módulos novos usam o padrão `if(/^xxx/.test(a) && xxxAct(a,b)) return;`.
- **Módulos novos:** ficam antes do comentário `/* ---------- Treino de musculação: ficha, modo treinar, descanso, recordes ---------- */`.
- **Salvar o dia:** `save(date)` carimba `_t`, guarda uma cópia no aparelho (`cofreGuardar`, no localStorage `cf-cofre-{uid}`) e envia depois de 450 ms (`cofreEnviar`, que faz `set` do documento inteiro).
  - Ao ler do servidor, `cofreConferir` restaura e reenvia a cópia local se ela for mais nova.
  - Ao sair do app, `cofreDescarregar` envia na hora.
  - O aviso "Enviando… / Sem internet" fica em `#syncpill`.
- **Leitura dos dados:** `diasBind` / `diasOuvir` ficam ouvindo os últimos 70 dias. Os dias antigos viram um resumo em `config/historico`.
- **iPhone instalado (PWA):**
  - `html.pwa` faz o `.wrap` virar o container de rolagem.
  - Depois que o teclado fecha, a tela é reposicionada.
  - A virada do dia é conferida ao voltar para o app (`viraDia`).
- **Relatórios:** `relView` (tela e versão completa para o PDF) usa `relDados()`, que calcula o período pelo `relPeriodo()` (`S.relPer` = 'sem', 'mes' ou 'pers').
  - Personalizado: datas em `S.relIni`/`S.relFim` (`relPersIntervalo`, máximo de 120 dias), atalhos "Desde o início do plano" (`relInicioPlano`: `S.prof.dini` ou o primeiro dia com registro), 30 e 90 dias. Até 10 dias mostra o "Dia a dia"; acima disso, o calendário.
  - Tela com botões Semanal/Mensal/Personalizado e setas para trocar o período (`relPerAct`).
  - Imagem estilo infográfico de 1 página em canvas (`relImgGerar`, `relImgPrep`, `relImgBox`), com o mesmo visual do relatório de bioimpedância (helpers `IC`, `icT`, `icPanel`).
  - Na semana aparece o "Dia a dia"; no mês, um calendário colorido.
  - Destaques e próximos passos são gerados automaticamente (`relDestaques`, `relInsights`).
  - Entradas: cartão "Relatório da semana" na visão semanal (`relsem`) e "Relatório do mês" na visão mensal (`rel`).
- **Quando o dia foi registrado:** `save()` chama `regMarca(date)`, que grava `_rg` no dia: `dia:1` se foi editado no próprio dia (até 10h do dia seguinte vale) e `dep:N` (maior atraso em dias) se foi editado depois. `regResumo()` alimenta a seção "Como os registros foram feitos" do relatório, o destaque na imagem e o ↺ no calendário e no dia a dia. Dias anteriores à v52 não têm `_rg` e aparecem como "sem essa informação".
- **Som do treino:** o bipe toca pelo `<audio>` (`BEEP_EL`, destravado com play mudo no toque) e, se falhar, pelo Web Audio (`beepWA`, destravado com um buffer silencioso). `S.prof.somModo`: 'misto' (padrão, `navigator.audioSession.type = 'ambient'`: toca junto com a música, mas não no silencioso) ou 'sempre' ('playback': toca no silencioso e pausa a música). A escolha aparece ao tocar em Testar som (`tsommodo`). Com o som desligado (`S.prof.somDesc === false`), nada toca. Não voltar a pular o `<audio>` quando existir `audioSession`: foi isso que deixou o bipe mudo na v52 a v55.
- **Personalizar Início:** `inicioModo()` lê `S.prof.iniModo` = 'simples' (padrão), 'completo' ou 'meu' (compatível com o antigo `S.prof.simples === false` → completo). `modoSimples()` é verdadeiro fora do Completo. Módulos em `INI_MODS` (resumo, agora, treino, agenda, seq, agua, remedios, bem, desafio, grupos, peso, calorias, jornada); Simples = `INI_SIMPLES`; no 'meu', ordem em `S.prof.iniOrd` e ligados em `S.prof.iniOn` (`iniOrdem`, `iniLigados`, `iniCard`; ações `inimodo`, `initog`, `iniup`, `inidn`; pelo menos um ligado). Avisos (cardio em andamento, instalar, notificações, retorno) sempre aparecem. Com Refeição da vez desligada, tocar numa refeição em Ainda hoje (`cabre`) abre o cartão dela.
- **Início enxuto:** `viewDay` chama `casaView`, que desenha os módulos ligados: `casaResumo` (anel, dias seguidos, remédios, refeições, kcal, água com +200/+500/+1 L), `casaAgora` (refeição da vez ou a escolhida em `S.mOpen[date]`, desenhada por `mealCompacto`: uma linha por item, "trocar ›"/"qtd ›" abre o painel em `S.cTroca`, extra em `S.cExtra`), `casaTreino` e `casaAgenda` (botões das outras refeições, `mtog`, e das doses de remédio, `remtoma`). No modo Completo, volta o Início completo antigo.
- **Situação da refeição:** `mealEstado(m, r)` dá 'nada' (neutro), 'plano' (verde, status ok de `mealCalc`; trocas entre opções do plano contam como plano), 'outro' (âmbar: parte, quantidade alterada ou extra, inclusive pulada com extra) e 'pulou' (cinza). Usado nos botões de Ainda hoje, que mostram todas as refeições do dia em ordem, inclusive a que está aberta em cima (contorno `.cur`), com as kcal de cada uma e no cartão compacto (borda `mc-<st>` e selo). O resumo mostra "Sobram X kcal hoje" ou "Passou X kcal da meta" (`.cs-saldo`).
- **Aba Mais:** substitui Perfil na barra (`S.tab = 'mais'`, `maisView`). Seções internas em `S.maisSec` (`MAIS_SEC`: bem, desafio, peso, ativ, resumo, bio, conq, perfil); ações `maisx`, `maisback`. `setTab('perfil')` abre Mais › Perfil.
- **Topo:** `topoProfs()` escreve no `#nutri` a nutricionista (🍽️) e o personal (🏋️, de `S.treino.prof`).
- **Lista de compras:** `S.mode = 'compras'` (`comprasView`, `lcGerar`, `lcFmt`, `comprasAct`). Multiplica os itens do plano pelos dias, usa a opção e a escolha mais marcadas nas últimas 3 semanas (`lcPreferidos`), agrupa em Hortifrúti/Carnes e ovos/Laticínios/Mercearia por palavras-chave (`LC_KW`). Estado só no aparelho: localStorage `cf-compras-{uid}` (dias, edit, tenho, ok, opc). Entradas: ＋, Planos e Mais.
- **Aviso de retorno:** `retornoCard` aparece no Início quando a data do plano (`PLANINFO.data`, dd/mm/aaaa) completa `S.prof.retDias` (30/45/60, escolhido no Perfil por `retornoPerfil`). "Lembrar em 7 dias" grava `S.prof.retorno = {plano, ate}`; "Gerar relatório" abre o relatório personalizado desde a data do plano.
- **Textos do topo:** data em `dataTopo()` ("Quinta, 19 de nov."); o botão Hoje some quando já está no período atual.
- **PDF do relatório (v59):** `pdfRender` nunca parte um tópico entre páginas: mede cada seção (`pdfMede`), distribui os tópicos inteiros e espalha a sobra para as páginas ficarem cheias. Página 2 em diante tem um cabeçalho curto (CheckFit · título · nome), o aviso final fica no pé da última página e cada página mostra "página X de Y". `pdfRenderFit` escolhe o maior tamanho de letra (`PG.f`) que cabe em 1 página ou, se não der, em 2 páginas cheias. O "Dia a dia" fica em uma coluna (só vira duas se passar de 92% da página). Há também o **PDF colorido** (`relPdfCor`), no mesmo visual da imagem: `relImgGerar(D, true)` monta páginas A4 (1080 × 1527, escala 1,5), com tópicos inteiros, equilíbrio entre as páginas, faixa curta do CheckFit no topo da página 2 e a faixa final no pé da última. A **imagem do relatório** agora é um story do Instagram (1080 × 1920, `relStoryGerar`, usada em `relImgPrep`): cabeçalho, variação de peso com gráfico, 6 números, calendário (ou os 7 dias na semana), destaques e faixa final; o espaço é distribuído para não sobrar vazio (menos destaques e células menores quando o mês tem 6 semanas). O relatório longo `relImgGerar` continua sendo usado só no PDF colorido.
- **Estimar com IA (v58):** janela `iaeSheet()` (estado `S.iae`, ações `iae*`, módulo antes do comentário de Engajamento). Abre pelo "+ Comi algo fora do plano" das refeições (botão `ia-{mid}`), pelo ＋ e por Mais › Alimentação. Fluxo: descrição + peso + foto (reduzida para 1100 px por `lerReduz(file, max)`) → `pushFn('estimarRefeicao')` → itens editáveis (kcal) → salva cada item como extra da refeição com `ia:1` (aparece com ✨). A tela sempre diz que é estimativa.
- **Figurinhas (v57):** modo "Figurinha" na janela de compartilhar (`postSheet`, `S.post.modo = 'figura'`, modelo em `S.post.fig`, ação `postfig`) para os tipos treino, cardio e dia. Código em `figuraPng(kind, ref, estilo)` com os helpers `fg*` (antes do comentário da musculação). Modelos: `FG_TREINO` (destaque, halteres, faixa, coluna), `FG_CARDIO` (contador, faixa) e `FG_DIA` (lista, grade/"Quadros", faixa). Visual escolhido por mim: caixas pretas com borda verde, iguais às minhas artes, e transparente em volta (`FG.modo = 'preto'`; o contorno é um anel escuro fino em `fgContorno`). Não colocar o branco em volta nem voltar para "só letras".
  - Treino: `fgDadosTreino` (de `treinoPostDados`). Cardio/atividade: `fgDadosCardio` (de `cardioPostDados`, que agora aceita o `ini` ou `data|índice` para registros antigos sem id e calcula as kcal de atividades manuais pelo `trainK`; selo "CARDIO CONCLUÍDO" para aparelhos e "TREINO CONCLUÍDO" para esportes). Resumo do dia: `fgDadosDia` (consumidas, água, kcal de todos os treinos do dia, déficit = `c.saldo`, que precisa da taxa basal do Perfil; sem ela mostra refeições no plano).
  - O 📸 aparece em todas as atividades em Treinos e atividades (exceto musculação com ficha, que já abre no fim do treino). Atividades novas registradas à mão ganham `ini`.
  - "Postar meu dia" também aparece em Mais › Calorias do dia.
- **Modo profissional (v60):** o cliente digita o código do profissional em Mais › Meu profissional (`MAIS_SEC.pro`, `proCard`, ações `pro*` em `proAct`) ou abre o link `?pro=CODIGO` (guardado em `cf-pro-conv`). Depois de aceitar o compartilhamento, grava `S.prof.pro = {cod, nome, tipo, desde, comp:1}`.
  - Marca: `PROX` (config do profissional; cache em `cf-pro`). `proVerifica()` roda no começo de cada `render()` e só age depois que o perfil carregou (`S.profOk`). `proTema()` troca as variáveis de cor (`<style id="pro-tema">`, `data-pro` no html) e `proTopo()` troca o logo do topo.
  - Figurinhas: `figuraPng` troca `FG.lime` pela cor `fig` do profissional, `fgLogo` desenha a logo dele (`fgLogoPro`), e as do resumo do dia ganham um selo com a logo embaixo (`proSelo`).
  - Resumo para o profissional: `save()` chama `proAgenda()` (envia 15 s depois, por `proSync`) para `pros/{COD}/pacientes/{uid}`. Formato: `{nome, email, desde, at, meta:{kcal, agua, refeicoes}, peso:{ini, atual}, dias:{AAAA-MM-DD:{k, ok, n, ag, p, tm, tk, t[], ex}}}`, últimos 30 dias. Não vai diário, cartas, humor nem remédios. Desligar apaga esse documento.
  - Relatórios e imagens: `icMarca` substitui "CheckFit" pela logo do profissional (quadro branco) nos cabeçalhos (relatório em imagem, story, bioimpedância, semana, jornada, `postFundo`); `proCores` troca `IC.navy/navy2/lime` (de `P.rel`) e `PDFC.accent`; o PDF mostra o nome e a logo dele (`proNomePdf`).
  - Artes de compartilhar (cartão, adesivo completo e barra, figurinha faixa): `proTile` desenha a logo num quadro branco no lugar da marca; os verdes dessas artes vêm de `CVP` (paleta trocada por `proCoresArte` a partir de `P.rel`) e `CV.lime`.
  - Pedido e aprovação: o profissional cria conta no `painel-pro.html` e manda o pedido (`proPedidos/{uid}`: nome, tipo, titulo, whatsapp, cod, logo em dataURL, cor, email, status pendente|aprovado|recusado). No app, o admin vê o cartão "Profissionais" no Painel (`proAdmCard`, ações `proadm*`): Aprovar cria `pros/{COD}` com as cores derivadas de uma cor só (`proDeriva`), grava `proAcesso/{email}` e marca o pedido; Desativar/Reativar muda `pros/{COD}.ativo`.
  - Liberação do paciente: ao ligar, grava `vinculos/{uid}` {cod}. `access()` libera (kind 'pro') quando `proLibera()`: profissional real, ativo, e sem remoção vencida. Nas regras, `ativo(uid)` aceita `pacienteLiberado(uid)`. Profissionais de demonstração não liberam. Na tela de acesso bloqueado aparece "Meu nutricionista ou personal usa o CheckFit" (`proBloqueio`).
  - Aceite: o link do painel leva um convite secreto (`?pro=COD&c=TOKEN`, guardado em `proConvites/{COD}`, que só o profissional e o admin leem). Quem entra pelo link já fica com status 'aceito'; quem só digita o código fica 'pendente' (manda só nome e e-mail) até o profissional tocar em Aceitar ou Recusar em "Aguardando você". Só 'aceito' libera o app (`S.proSt`, regra `pacienteDe`). "Gerar um link novo" troca o convite.
  - Remoção: no painel, "Remover da minha lista" marca `pros/{COD}/pacientes/{uid}` com removido:true e removidoEm. O app do paciente escuta esse documento (`proEscuta`), mostra o aviso e libera por mais 7 dias (`PRO_GRACA`); depois `proGraca` desliga sozinho (`proDesliga`). Profissional desativado: `PRO_OFF`, sem marca e sem liberação.
  - Preenchido depois: `proMarcaDia(date)` (chamada no `save`) guarda em `d.noDia` as refeições marcadas no próprio dia (até 4h do dia seguinte) e em `d.depois` quando o dia foi completado mais tarde (só a partir de 2026-11-30). O resumo leva `nd` (refeições no dia), `pd` e `rt` (`regTipo`). No painel: ✎ nos quadrados, "x% no dia" ao lado da adesão, aviso no detalhe e "✎ em dd/mm" na tabela.
  - Painel: mostra código, link (`APP_PAG` = '' aponta para o index.html; use 'teste.html' para testar versões novas), QR (biblioteca qrcode-generator pelo jsDelivr) e botão de WhatsApp. Paciente sem registros nos 3 primeiros dias aparece como "Novo".
  - Profissionais de demonstração (fictícios) em `PRO_DEMO`: RMPERF (personal) e MDNUTRI (nutricionista), com imagens em `pros/IMG_0465.png` a `IMG_0468.png` (logo e marca de cada um). Os reais ficam em `pros/{COD}` {nome, tipo, titulo, marca, logo (dataURL), fundo, fig, claro{btn, btnInk, accent, accentSoft, brand, brand2}, escuro{…}, ativo}.
  - Acesso do profissional: `proAcesso/{email}` {cods:[…]}. Painel separado em `painel-pro.html` (login do Firebase; `?demo=RMPERF` ou `?demo=MDNUTRI` mostra pacientes fictícios sem login).
  - Prévia com logo (v62): no painel de administrador, cartão `proPrevCard` (estado `A.prv`, ações `prv*`). Monta `PRO_PREVIA` {cod:'PREVIA', nome, tipo, titulo, logo, marca, ...proDeriva(cor)} só na memória: `proVerifica` usa a prévia no lugar do profissional real e `proComp` não envia resumo durante a prévia. Recarregar ou sair da conta encerra. Serve para gravar a demonstração com a logo de um profissional sem criar código nem cadastro.
  - Demonstração do painel com outra marca (v62): no `painel-pro.html?demo=…`, o quadro "Mostrar esta demonstração com a marca de outro profissional" (`dmCard`, `dmAplica`, estado `st.dm`) troca nome, tipo, título, cor e logo só na aba (guarda em `sessionStorage` 'cf-dm'; "Voltar ao exemplo" apaga). Código de exemplo gerado do nome (`codDe`).
  - Resumo ampliado (v61, `v:2`): `proDados` manda 62 dias (`PRO_DIAS`) e `bio` (últimas 6 avaliações, sem impedância, `proBio`). Cada dia (`proDia` + `proExtra`) tem também `rf` [[refeição, status ok|adj|extra|pend, kcal]], `xs` [[nome, kcal, ia, refeição]] (até 10), `tr` [[atividade, min, kcal]], `mu` [{f, min, s, v, ex:[[nome, séries, maior kg, maior rep]]}] (`proMusc`) e `md` {medida: valor}. Cerca de 20 KB para 62 dias.
  - Relatório no painel (v61): botão "Relatório" no detalhe do paciente → `relTela`/`relatorio(P)`/`relCalc(P)` (estado `st.rel` {id, per '7'|'30'|'60'|'c', ini, fim}). Marca e cores do profissional; ordem das seções muda para personal (treino primeiro). PDF por `window.print()` (CSS `@media print` só mostra `#rep`); imagem por html2canvas 1.4.1 do jsDelivr (`relImagem`, compartilha ou baixa o PNG). Pacientes com app antigo (sem `rf`) mostram só o básico e um aviso.
- **Artes do treino de musculação (v60):** módulo `ta*` (`taDados` a partir de `treinoPostDados`; cores `taCores`: acento `claro.btn` do profissional e `fig` em fundo escuro; `taLogoImg('claro')` deixa as partes escuras da logo brancas). Cartão: Claro (`taCartaoClaro`) ou Escuro (`taCartaoEscuro`, fundo com o kettlebell em cinza e frase), escolha em `S.post.est` (ação `postest`). Figurinha (`FG_TREINO`): Vertical (`taVertical`, com brilho branco), Lista (`taLista`, texto branco), Faixa clara (`taFaixaClara`) e Faixa (`taFaixa`, duas linhas em branco). Adesivo: Barra (`taBarra`, vidro escuro) e Completo (`taVertical`). Com minha foto (`taFoto`): barra, lista (rodapé) ou faixa (topo). As calorias do treino aparecem como "Calorias estimadas" (fórmula por MET, não é IA). Cardio, resumo do dia e WOD continuam com as artes antigas.
- **Postar prato (v60):** botão 📸 em cada refeição marcada (`pratoBtn` em `mealCompacto` e `mealCard`). Janela `pratoSheet` (estado `S.prato`, ações `prato*`, preferências em `S.prof.pratoPref`: modo, lay, kcal, logo). `pratoDados` monta nome, hora, itens do plano + extras (o parêntese de um item da IA vira a descrição), kcal, selo (No plano / Plano ajustado / Plano + extra) e se houve IA. Layout **Vertical** (padrão, `pratoVertical`: logo, pílula refeição • hora, prato, descrição, pílula de kcal na cor do profissional, selos; na story fica sobre um degradê claro com a logo colorida, na figurinha em branco com sombra) ou **Uma linha** (`pratoFaixa`/`pratoPecas`: texto branco com sombra e fios na cor do profissional). "Estimativa por IA" sempre por extenso. Logo na foto: contorno branco (padrão), branca ou colorida. Story 1080×1920 (a foto não sai do aparelho) ou figurinha sem fundo. Opção de esconder as calorias.
- **Assistente de treino com IA (v64):** `gtAbre`/`gtView`/`gtAct` (estado `S.gt`, modo `gertreino`). Triagem PAR-Q de 7 perguntas que não sai do aparelho (com "sim", pede liberação médica antes de continuar); questionário por botões (objetivo, experiência, dias, tempo, local, prioridade, limitações, o que evitar, observação) → `gerarTreino` → reaproveita a tela "Confira sua ficha" (`S.ler` com `gerado:true`, textos próprios, botão "Mudar as respostas e gerar de novo") e salva como `config/treino` origem 'ia'. `gtPode()` esconde o assistente quando a pessoa está ligada a um personal (ou na prévia de um personal), para não concorrer com o profissional. Botões em Planos › Ficha de treino ("✨ Criar meu treino com IA" e "✨ Novo treino com IA").
- **Proteína estimada (v63):** `dayProt(date)` soma a proteína do que foi marcado: itens do plano pelo cache `PROT` (chave `protKey(nome, quantidade)` → gramas; guardado em `localStorage` 'cf-prot' e em `config/proteina` {json}), extras da IA pelo campo `p`, extras da TACO por `TACO[i][3] × g / 100`. Itens sem valor vão para `protPend()` e `protSync()` chama `estimarProteina` (até 150 por vez; `protTentados` evita repetir na sessão; erro espera 3 h). Disparo: `setPlan` e `protLinha`. Meta: `S.prof.protMeta` (Perfil › Meus dados) ou padrão 1,6 g × peso (`protMeta()`). Aparece no Resumo do dia (`protLinha`, ≥ 90% = na meta), no relatório (`protRel`, seção "Proteína (estimativa)"; hoje só entra depois das 21h) e no resumo do profissional (`pt` por dia, `protMeta` no topo; painel mostra média, dias na meta e coluna "Prot.").
- **Bioimpedância (v61):** campos novos `mesq` (músculo esquelético), `gsub` (gordura subcutânea), `smi`, `pont` (pontuação); `mine` virou "Minerais (massa óssea)". Impedância com frequência livre: `b.imp` = {"20":{bE…}, "100":{…}}; o formulário tem um select por linha (`im-f-{i}`, `IMP_FQ`) e `impKeys(imp)` ordena. Leitura pela foto: `bioIABox`/`bioIALer` (até 3 imagens, `lerReduz(f, 2000)`) → `pushFn('lerBio')` → `S.bioPre` (valores no formulário), `S.bioPreK` (campos marcados com a classe `ia`), `S.bioPreDate` (data do relatório); o `mount` usa a chave `bio-ia{n}` para trocar os valores; `bioIALimpa()` ao salvar, voltar ou abrir outra.
- **Refeições:** ficam encolhidas (`mealCard`, `mealHead`, `mealDaVez`, `mealAct`). A refeição da hora abre sozinha. "Marcar tudo" ou "Pulei" fecham e passam para a próxima.

## Dados no Firestore
- `users/{uid}`:
  - `dias/{AAAA-MM-DD}`: meals, agua, peso, treinos, musc, cardio, tomas, med, bio, bem, `_t`;
  - `config/plano`, `config/treino` (origem: prof, proprio ou ia);
  - `config/perfil`, `config/historico`, `config/alimentos`, `config/ajustes`;
  - `diario/*`.
- `pros/{COD}`, `pros/{COD}/pacientes/{uid}`, `proAcesso/{email}`, `proPedidos/{uid}`, `proConvites/{COD}`, `vinculos/{uid}`: modo profissional (v60).
- `assinaturas/{uid}`: `ativoAte` ou `vitalicio`. A regra `ativo(uid)` libera a gravação.
- `lembretes/{uid}`: tokens de notificação, preferências, refeições, remédios, fuso, descanso.
- `iaUso/{uid}`: limite de 5 leituras de plano por dia (`dia`, `n`) e de 15 estimativas de refeição por dia (`estDia`, `estN`, tokens em `estTokE`/`estTokS`).
- Grupos:
  - `codigos/{CODIGO}` {gid, admin, nome};
  - `grupos/{gid}` {nome, codigo, admin, membros[]}, com as subcoleções `membros/{uid}`, `desafios/{did}/part/{uid}` e `mural/{mid}`.
  - Convite por link: `?g=CODIGO`.
- Outras coleções do painel de admin: `clientes`, `log`, `app`.
- **Atenção nas regras:** usar `$(db)` (não `$(database)`).

## Servidor (functions/index.js, Cloud Functions v2)
- `agendar` / `enviarAgendado`: aviso de fim do descanso.
- `testar`: notificação de teste.
- `lembretesTick`: roda a cada 15 min (refeições, água, peso, sequência, cartas, remédios).
- `lerPlano`: lê foto ou PDF do plano alimentar ou da ficha de treino com o Claude (modelo `claude-sonnet-5-5`, tools `salvar_plano`/`salvar_ficha`, max_tokens 32000, timeout de 540 s).
- `estimarRefeicao` (v58): estima calorias de comida fora do plano a partir de descrição, peso/tamanho e foto opcional (modelo `claude-haiku-5-5`, tool `salvar_estimativa`, max_tokens 4000, timeout 90 s, limite de 15 por dia). Devolve `{ok, itens:[{nome, porcao, g, kcal, p, c, gd}], confianca, obs, dica, restantes}`. A foto não é guardada.
- `lerBio` (v61): lê o relatório da balança ou do exame (até 3 imagens, modelo `claude-sonnet-5-5`, tool obrigatória `salvar_bio`, limite de 6 por dia em `iaUso/{uid}.bioN`). Ignora dados pessoais, confere faixas plausíveis e converte % em kg quando só há percentual. Devolve `{ok, bio:{campos do app, seg, imp}, data, restantes}`. A imagem não é guardada.
- `estimarProteina` (v63): recebe [{n, q}] (até 150), modelo `claude-haiku-5-5`, ferramenta `salvar_proteina` com tool_choice auto, limite de 8 chamadas por dia (`iaUso/{uid}.protN`). Devolve [{i, g}].
- `gerarTreino` (v64): recebe as respostas do questionário e sexo, idade e peso; modelo `claude-sonnet-5-5` com o mesmo `FICHA_SCHEMA` e `iaParaFicha` da leitura de ficha (tool_choice auto); limite de 5 por mês (`iaUso/{uid}.genMes/genN`). Devolve {ok, treino (prof 'CheckFit (IA)', fonte 'ia-gerado'), duvidas, restantes}.
- `avisarDesafio`: avisa os membros do grupo sobre um desafio novo.
- **Como o app chama o servidor:** por `fetch` em `https://us-central1-dieta-alexandre.cloudfunctions.net/<nome>` com o token do usuário. Não usar o SDK de functions, porque ele quebra o service worker das notificações.

## O que já está pronto
Login e assinatura manual, plano da nutricionista (por texto ou leitura com IA), modo "monte o seu", modo hábitos, água, peso, medidas, bioimpedância, musculação com ficha (semanas e periodização, descanso, recordes, cartão de story), cardio, suplementos e remédios com estoque, notificações push, Minha Jornada com cartas para o futuro, grupos e desafios fase 1 (prontos, personalizado e perda de peso com ranking em %), refeições encolhidas, cópia de segurança do dia, relatório semanal, mensal e personalizado em imagem e PDF, Início personalizável (Simples, Completo ou Do meu jeito) com aba Mais, lista de compras, aviso de retorno à nutricionista e figurinhas sem fundo para os Stories (treino, aeróbio e resumo do dia).

## Pendências e próximos passos
1. Apagar os 2 grupos órfãos "Desafio teste" (Editar › Encerrar).
2. Próximas melhorias do documento "CheckFit — melhorias para implementar e testar": link do profissional (substitui a ideia da área da nutricionista), teste grátis (depende de uma Cloud Function para liberar o acesso e, de preferência, de pagamento automático), fotos de progresso, indique e ganhe. (Bioimpedância por foto ficou pronta na v61.)
3. Depois: pagamento automático, grupos fase 2, lojas (App Store e Google Play).
4. Ideia em aberto: juntar as alterações quando o app for usado em dois aparelhos ao mesmo tempo (hoje vale a última gravação).
5. Ideia pequena: mostrar "500 ml 💧" em vez de "0 kcal" nas refeições só de água.

## Documentos já feitos (artefatos no Claude)
- Manual do CheckFit: https://claude.ai/artifact/AmcE5kqVTQVz9BkU52cpYD
- CheckFit para nutricionistas, argumento de venda: https://claude.ai/artifact/EeMww8fExA5PG1ijD688Qi

## Como testar antes de entregar
Pegue o `index.html` do repositório e teste com Playwright no Chromium, simulando um iPhone e trocando o Firebase por um stub em memória. Sempre confira se não há erros de JavaScript e mande prints das telas novas antes de eu subir.
