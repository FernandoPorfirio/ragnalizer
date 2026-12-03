# Roteiro de coleta (console-capture.js)

Um painel no canto inferior esquerdo mostra, na hora, o **próximo passo** e o estado de cada herói:
✔ concluído · ◐ parcial · ✗ ausente · – não se aplica. O painel não recebe cliques e nada é logado
no console. O script só lê a tela; todos os cliques são seus.

Sem limite fixo de tempo: quando **tudo** fica ✔ ele baixa o arquivo sozinho após 15 s
(limite de segurança: 30 min). `rgStop()` encerra e baixa a qualquer momento; `rgSave()` baixa um
snapshot parcial sem parar.

## Antes
1. Jogo aberto e logado em `ragnaidle.com.br/play`. Feche o chat.
2. F12 → Console → (1ª vez) digite `allow pasting` → cole o script → Enter.
3. **Captura complementar** (opcional): `rgLoad(<cole aqui o conteúdo do JSON anterior>)`. O que já
   foi coletado conta como ✔ e o arquivo final traz as duas sessões mescladas.

## 1. Personagens (opcional)
- A quantidade de heróis vem do "1/4" da ficha. Abrir **Personagens** só acrescenta nomes de quem ainda não foi aberto.

## 2. Ficha de cada herói
Abra a ficha e use ◀ ▶ para trocar de herói. Em cada um:

| Aba | O que fazer |
|---|---|
| Atributos → **Atributos e números** | só abrir |
| Atributos → **Análise de poder** | só abrir |
| **Habilidades** | passe o mouse em **todas** as skills (equipadas primeiro, depois as não aprendidas) e em cada arquétipo |
| **Equipamento** | passe o mouse em cada peça vestida; para **prévia de troca**, passe o mouse nos itens da lista Equipáveis |
| **Evolução** | só abrir |
| **Visual** | só abrir |

O painel mostra `skills 12/23` por herói; o essencial (abas + skills equipadas + arquétipos + peças)
aparece como "essencial ✔" no topo.

## 3. Inventário
- **Equipamento** (de preferência no modo **☰ Lista**), depois **Cartas** e **Gemas**: só abrir cada aba.
- Passe o mouse nos itens que você quer no catálogo (candidatos a troca).

## 4. Fim
- Com tudo ✔ o painel conta 15 s e baixa `ragnaidle-<data>.json`. `rgStop()` encerra antes.
- `rgHide()` / `rgShow()` escondem o painel · `rgStatus()` devolve a cobertura · `rgData()` devolve o JSON atual.

## 5. Normalizar e validar (Node, offline)
```
node scripts/normalize.cjs data/captura1.json [data/captura2.json ...] -o data/normalized.json
```
Mescla as sessões (a mais recente vence, aba a aba), cria ids estáveis de skill com aliases
(nomes internos como `LG KINGS GRACE`), estrutura os tooltips, separa definição × instância de item
e imprime a cobertura e as validações cruzadas. Testes: `node --test scripts/test/*.test.cjs`.

## O que vai no JSON da captura (schema `ragnalizer.capture/2`)
- `meta`: versão do coletor, do schema e do jogo (`game.release`), início e duração.
- `account`: nível, zeny, bolsa; `inventory.tabs.<aba>` com as linhas e o horário de cada aba.
- `heroes.<nome>`: `tabTimes` (horário de cada aba), cabeçalho (com `approx` = texto original dos números
  abreviados), atributos, status de combate com tetos, origem do poder, pesos, loadout, arquétipos,
  árvore, evolução, equipamento, visual, tooltips de **todas** as skills vistas e dos arquétipos.
- `items.<nome>`: tipo, slot, raridade, requisitos, status atuais, `refineBonuses` (bônus futuros),
  efeitos, `cards`/`gems` (`usados/total`), cópias, origem.
- `equipmentPreviews`: herói, item candidato, status antes e variação mostrada na prévia.
- `coverage`: estados por herói/aba/skill/arquétipo/peça/encaixe/inventário.

Ajustes no topo do script: `PANEL_CORNER`, `FINISH_WHEN` (`full` · `essential` · `manual`),
`AUTO_FINISH_S`, `MAX_MINUTES` (0 = sem limite), `INCLUDE_RAW` (linhas brutas para depurar).
