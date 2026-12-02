# Caderneta Viva

Aplicação web estática (**React + Vite + Leaflet**) para consulta ao Calendário Nacional de Vacinação (2026), painel de cobertura vacinal municipal, mapa de cobertura com ranking abaixo da meta e busca de unidades de saúde próximas (CNES/SUS).

> **Segurança e chaves:** o arquivo `.env` com as credenciais do Supabase **não é versionado no GitHub** (está no `.gitignore`). Ao clonar ou publicar o repositório, a aplicação funciona imediatamente usando as bases públicas já incluídas em `data/` — ou pode ser conectada ao seu próprio projeto **Supabase + Edge Function** seguindo o passo a passo abaixo.

## Arquitetura e fontes de dados

- **Frontend web (`client/`)**: página React + Leaflet publicada em hospedagem estática (Vercel, GitHub Pages, Netlify) ou executada localmente.
- **Dados incluídos (`data/` e `config/`)** *(fallback automático caso não haja `.env`)*:
  - `data/calendario.json`: 65 itens oficiais do Calendário Nacional de Vacinação (2026) por faixa etária (Criança, Adolescente/Jovem, Adulto, Idoso e Gestante).
  - `data/populacao_ibge.json` e `data/malha_uf.geojson`: população residente por faixa etária (IBGE Censo 2022, Tabela 9514) e malha municipal dos 92 municípios do RJ.
  - `data/vacinacao_agregada.json`: doses aplicadas agregadas por município, vacina e dose (DataSUS / TabNet PNI, 2022), sem dados individuais.
  - `data/unidades.json`: 1.995 estabelecimentos ativos do SUS (UBS/Centros de Saúde e Postos de Saúde) obtidos da API oficial do CNES (`apidadosabertos.saude.gov.br`), com coordenadas geográficas.
- **Banco e API no Supabase (`supabase/`)** *(opcional)*:
  - `supabase/schema.sql`: tabelas com Row Level Security (RLS) liberada apenas para leitura pública (`SELECT`).
  - `supabase/functions/cnes-unidades/index.ts`: **Edge Function** em Deno que atua como proxy CORS para consultar a **API oficial do CNES / Ministério da Saúde em tempo real** quando o usuário seleciona um município na aba **Onde vacinar**.
- **Carga de dados (`scripts/carga_dados.py`)**: script Python para consultar APIs do IBGE, terminologia RNDS e OpenDataSUS, agregar localmente descartando colunas identificáveis e enviar ao Supabase (`--supabase`).
- **Privacidade**: a data de nascimento digitada em **Minha família** é processada exclusivamente na memória do navegador e nunca é enviada ao servidor nem salva.

---

## Como executar localmente (ou via pendrive)

Requer **Node.js 20+** instalado:

```bash
npm install
npm run dev
```

O site abrirá em `http://localhost:3000`.

### Gerar versão estática (`client/dist/`) para apresentação sem Node.js

No seu computador (antes de copiar para o pendrive), gere o build de produção:

```bash
npm run build
```

No PC da apresentação (sem precisar instalar Node.js), abra o terminal na pasta do projeto dentro do pendrive e sirva os arquivos compilados com Python:

```bash
python -m http.server 3000 -d client/dist
```

Depois acesse `http://localhost:3000` no navegador. *(Abrir o `index.html` direto com dois cliques via `file://` não funciona porque navegadores bloqueiam módulos ES fora de um servidor HTTP.)*

---

## Como publicar na Vercel (passo a passo)

O repositório já possui o arquivo `vercel.json` configurado para gerar o build a partir da raiz (`npm run build`) e publicar `client/dist`.

1. Crie uma conta em [vercel.com](https://vercel.com), clique em **Add New → Project** e importe o repositório do GitHub.
2. Em **Configure Project** (ou depois em **Settings → Build & Development Settings**), confira as opções:
   - **Framework Preset:** `Vite`
   - **Root Directory:** deixe vazio (raiz do repositório)
   - **Build Command:** `npm run build`
   - **Output Directory:** `client/dist` *(se a Vercel mantiver `dist` selecionado, ative **Override** e preencha `client/dist`)*
3. **(Opcional — para usar seu próprio Supabase em tempo real)** Em **Settings → Environment Variables**, adicione apenas as duas variáveis públicas de leitura:
   - `VITE_SUPABASE_URL`: URL do seu projeto no Supabase
   - `VITE_SUPABASE_ANON_KEY`: chave pública (`anon` ou `sb_publishable_...`)
   > ⚠️ **Nunca** adicione `SUPABASE_SERVICE_ROLE_KEY` (`sb_secret_...`) na Vercel nem em variáveis `VITE_*`.
4. Clique em **Deploy** (ou **Redeploy** após alterar variáveis).

---

## Como criar seu próprio backend no Supabase (banco + Edge Function)

Como as chaves privadas não ficam no GitHub, qualquer pessoa que clonar o projeto pode criar seu próprio backend gratuito no Supabase:

### 1. Criar o projeto e as tabelas
1. Crie um projeto gratuito em [supabase.com](https://supabase.com).
2. No menu lateral, abra **SQL Editor**, cole todo o conteúdo de `supabase/schema.sql` e clique em **Run**.

### 2. Popular o banco de dados (opcional)
1. Copie `.env.example` para `.env` na raiz do projeto:
   ```env
   VITE_SUPABASE_URL=https://SEU-PROJETO.supabase.co
   VITE_SUPABASE_ANON_KEY=sua_chave_publica_ou_sb_publishable
   SUPABASE_SERVICE_ROLE_KEY=sua_chave_privada_ou_sb_secret
   ```
2. Envie os dados oficiais já consolidados para o seu Supabase com Python:
   ```bash
   python scripts/carga_dados.py --uf RJ --ano 2022 --arquivo-agregado data/vacinacao_agregada.json --supabase --enviar-calendario
   ```

### 3. Publicar a Edge Function `cnes-unidades` (CNES em tempo real)
A função `supabase/functions/cnes-unidades/index.ts` consulta a API oficial do Ministério da Saúde (`apidadosabertos.saude.gov.br/cnes/estabelecimentos`) sem bloqueio de CORS no navegador.

**Pelo painel do Supabase (sem instalar CLI):**
1. No painel do projeto, acesse **Edge Functions → Deploy a new function → Via Editor**.
2. Defina o nome exato da função como **`cnes-unidades`**.
3. Cole o conteúdo de `supabase/functions/cnes-unidades/index.ts` no editor.
4. Nas configurações da função, **desative a opção Verify JWT / Enforce JWT** (necessário caso seu projeto use a chave moderna `sb_publishable_...`, que já é validada internamente pelo `withSupabase`).
5. Clique em **Deploy**.

**Ou pela Supabase CLI:**
```bash
supabase login
supabase link --project-ref SEU_PROJECT_REF
supabase functions deploy cnes-unidades --no-verify-jwt
```

### 4. Como verificar se está conectado
- Na aba **Onde vacinar**, selecione um município (ex.: *Rio de Janeiro* ou *Niterói*).
- Se a Edge Function estiver ativa e as variáveis configuradas, aparecerá o selo **CNES em tempo real** acima da lista de unidades (e no DevTools `F12 → Network`, a chamada `POST .../functions/v1/cnes-unidades` retornará `200 OK`).
- Sem `.env` ou offline, o sistema funciona normalmente usando os arquivos locais de `data/`.

---

## Testes

```bash
npm test
python -B -m unittest scripts/test_carga_dados.py
```

