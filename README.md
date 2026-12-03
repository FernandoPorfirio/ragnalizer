# Ragnalizer

Ferramenta local para **ler** a sua conta do [RagnaIdle](https://www.ragnaidle.com.br) e transformar o
que aparece na tela em dados estruturados para análise de builds: atributos, status de combate,
skills, loadout, arquétipos, equipamentos, inventário.

Ela não joga por você. Só lê, organiza e valida, e você decide o que fazer com isso.

> ⚠️ **Projeto pessoal, não oficial**, sem vínculo com os desenvolvedores do RagnaIdle. As regras do
> jogo proíbem injeção de código e programas de terceiros. O coletor roda no Console do navegador,
> então **use por sua conta e risco**. Leia [Segurança e limites](#segurança-e-limites) antes.

---

## Como funciona

```
 Jogo (navegador)                 Arquivo                    Node (offline)
┌──────────────────────┐   ┌───────────────────────┐   ┌──────────────────────────────┐
│ console-capture.js   │──▶│ ragnaidle-<data>.json │──▶│ normalize.cjs                │
│ · lê a tela (DOM)    │   │ captura estruturada   │   │ · mescla sessões             │
│ · painel com roteiro │   │ (schema capture/2)    │   │ · ids de skill + aliases     │
│ · baixa um .json     │   └───────────────────────┘   │ · tooltips → propriedades    │
└──────────────────────┘                               │ · item: definição/instância  │
                                                       │ · validações cruzadas        │
                                                       └──────────────┬───────────────┘
                                                                      ▼
                                                         data/normalized.json
```

1. **Coleta**: um script colado no Console do DevTools observa as janelas e os tooltips que **você**
   abre. Um painel flutuante mostra o próximo passo e o que falta (✔ ◐ ✗) para cada herói.
2. **Normalização**: um script Node mescla uma ou mais capturas, cria identificadores estáveis,
   estrutura os textos dos tooltips e valida a coerência entre as fontes.

## Requisitos

- Navegador com DevTools (Chrome, Edge ou Firefox) e conta no RagnaIdle.
- [Node.js](https://nodejs.org) 20 ou mais recente, só para normalizar e rodar os testes. Não há dependências.

## Uso rápido

### 1. Coletar no jogo
1. Abra `ragnaidle.com.br/play`, faça login e feche o chat.
2. F12 → **Console**. Na primeira vez, digite `allow pasting` e Enter.
3. Cole o conteúdo de [`scripts/console-capture.js`](scripts/console-capture.js) e aperte Enter.
4. Siga o painel no canto inferior esquerdo: abra a ficha de cada herói, passe por todas as abas e
   passe o mouse nas skills, nos arquétipos e nos itens.
5. Com tudo ✔, o arquivo `ragnaidle-<data>.json` é baixado sozinho. Para encerrar antes, use `rgStop()`.

O passo a passo completo está em [`scripts/ROTEIRO.md`](scripts/ROTEIRO.md).

| Comando no console | O que faz |
|---|---|
| `rgStop()` | encerra e baixa o JSON |
| `rgSave()` | baixa um snapshot parcial sem parar a coleta |
| `rgLoad(json)` | soma uma captura anterior (coleta complementar) |
| `rgStatus()` | devolve a cobertura atual |
| `rgData()` | devolve o JSON atual |
| `rgHide()` / `rgShow()` | esconde ou mostra o painel |

### 2. Normalizar e validar
Copie as capturas para `data/` (pasta ignorada pelo git) e rode:

```powershell
node scripts/normalize.cjs data/ragnaidle-<data>.json -o data/normalized.json
```

Para normalizar o último download direto da pasta Downloads (PowerShell):

```powershell
$f = Get-ChildItem "$env:USERPROFILE\Downloads\ragnaidle-*.json" | Sort-Object LastWriteTime -Descending | Select-Object -First 1; Copy-Item $f.FullName data\; node scripts\normalize.cjs "data\$($f.Name)" -o data\normalized.json
```

Com vários arquivos, as sessões são mescladas. Em cada aba de cada herói vale a captura mais recente;
tooltips e itens se somam. O terminal mostra um resumo:

```
Sessões: 2 · heróis 4/4 · itens 135 · instâncias 86 · prévias 0
  ◐ Heroi1     ✔attributes ✔power ✔skills ✔equipment ✔evolution ✔visual · skills 12/23 · ...
Validação: 0 erro(s) · 0 aviso(s) · 23 nota(s)
  info:loadout-alias ×9
  info:skill-divergence ×14
```

## O que é coletado

**Captura** (`ragnalizer.capture/2`):

| Bloco | Conteúdo |
|---|---|
| `meta` | versão do coletor, do schema e do jogo; início e duração |
| `account` | nível, zeny, bolsa; linhas de cada aba do inventário com horário |
| `heroes.<nome>` | horário de cada aba, cabeçalho (poder, DPS, HP efetivo), atributos, status de combate com tetos, origem do poder, peso de cada peça, ganho por atributo, loadout, arquétipos, árvore de skills, evolução, equipamento, visual, tooltips |
| `items.<nome>` | tipo, slot, raridade, requisitos, status atuais, bônus futuros de refino, efeitos, encaixes de carta/gema |
| `equipmentPreviews` | prévia de troca de equipamento: candidato, status antes e variação |
| `coverage` | estado de cada parte: `missing` · `partial` · `done` · `n/a` |

**Normalizado** (`ragnalizer.normalized/1`):

- **Skills** com `id` estável e `aliases`. O loadout às vezes usa nomes internos ou em inglês
  (`LG KINGS GRACE`, `Bow Mastery`), que são ligados à árvore por posição, nome, semelhança ou eliminação.
- **Tooltips estruturados**: elemento, alcance, dano (%, atributo, base, incremento por nível, golpes),
  dano por HP, recarga, SP, duração, uptime, escopo (party/individual) e modificadores. O texto original é mantido.
- **Divergências** entre o tooltip e a árvore ficam registradas; uma fonte nunca sobrescreve a outra em silêncio.
- **Itens** separados em `definitions` (o item) e `instances` (a peça vestida ou a pilha na bolsa), com
  dono, local e elegibilidade por classe e nível. Campos que a tela não mostra ficam `null` e entram em `unknown`.
- **Validações** semânticas e cruzadas entre roster, atributos, equipamentos, loadout e status:
  status obrigatórios ausentes, skill equipada sem nível, peça inelegível, contagem de slots, entre outras.

## Estrutura

```
ragnalizer/
├── scripts/
│   ├── console-capture.js        # coletor para o Console (também exporta os parsers para o Node)
│   ├── console-capture-debug.js  # captura bruta com HTML e caminhos, para mapear seletores
│   ├── normalize.cjs             # CLI: mescla, normaliza e valida
│   ├── lib/normalize.cjs         # modelo normalizado e validações
│   ├── ROTEIRO.md                # roteiro de coleta
│   └── test/
│       ├── *.test.cjs            # testes (node:test)
│       ├── make-fixtures.cjs     # gera fixtures anonimizadas a partir de data/
│       └── fixtures/             # capturas reais anonimizadas (Heroi1..N, Conta)
├── data/                         # suas capturas (ignorado pelo git)
└── package.json
```

## Testes

```powershell
npm test
```

Os testes usam capturas reais **anonimizadas** e não confiam no parser só porque ele gerou um JSON
válido. Eles verificam:

- números em pt-BR: `230 mil`, `1,1 mi`, `807k`, `1.6M`, `12.666`;
- presença de MATK/MDEF;
- cobertura e falsos positivos;
- mescla de sessões;
- aliases do loadout;
- estrutura dos tooltips;
- elegibilidade de itens;
- que a validação detecta capturas antigas com dados faltando.

Para gerar novas fixtures a partir das suas capturas:

```powershell
node scripts/test/make-fixtures.cjs data/<captura-debug>.txt data/<captura>.json
```

## Segurança e limites

O coletor foi feito para ser o mais passivo possível:

- **Só leitura**: lê o texto que já está na tela, via `MutationObserver`. Não clica, não digita, não altera nada.
- **Sem automação**: não faz farm, combate, compras, evolução nem distribuição de atributos.
- **Sem credenciais**: não lê cookies, `localStorage`, tokens nem senhas.
- **Sem rede**: não intercepta nem faz requisições. A versão do jogo vem da lista de recursos já
  carregados pelo navegador. O JSON é gerado localmente e baixado direto no seu computador.
- **Isolado**: o painel fica num Shadow DOM fora da página do jogo e ignora cliques (`pointer-events: none`).
- **Leve**: só lê o layout quando o texto muda e agrupa as leituras para não pesar no jogo.

Mesmo assim, colar código no Console vai contra as regras do jogo. A responsabilidade é de quem usa.
As capturas contêm dados da sua conta: guarde-as em `data/` e não as publique.

## Licença

[MIT](LICENSE). RagnaIdle e seus conteúdos pertencem aos respectivos donos.
