-- Schema do banco de dados no Supabase para o sistema Caderneta Viva
-- Sem dados pessoais identificáveis e sem armazenamento de data de nascimento.

create table if not exists public.calendario_vacinal (
  id bigserial primary key,
  vacina text not null,
  idade_meses_inicio integer not null check (idade_meses_inicio >= 0),
  doses text not null,
  observacao text not null default ''
);

create index if not exists idx_calendario_idade
  on public.calendario_vacinal (idade_meses_inicio asc);

create table if not exists public.municipios_ibge (
  codigo_ibge text primary key,
  uf text not null,
  nome text not null,
  pop_total integer not null default 0,
  pop_0_a_4_anos integer not null default 0,
  pop_menor_1_ano integer not null default 0,
  pop_1_ano integer not null default 0,
  atualizado_em timestamptz not null default now()
);

create index if not exists idx_municipios_uf
  on public.municipios_ibge (uf);

create table if not exists public.vacinacao_agregada (
  id bigserial primary key,
  uf text not null,
  ano integer not null default 0,
  municipio_ibge text not null references public.municipios_ibge (codigo_ibge) on delete cascade,
  municipio_nome text not null,
  vacina text not null,
  dose text not null,
  doses_aplicadas integer not null default 0 check (doses_aplicadas >= 0),
  atualizado_em timestamptz not null default now(),
  constraint uq_vacinacao_agregada unique (uf, ano, municipio_ibge, vacina, dose)
);

create index if not exists idx_vacinacao_uf_ano
  on public.vacinacao_agregada (uf, ano);

create index if not exists idx_vacinacao_municipio
  on public.vacinacao_agregada (municipio_ibge);

create table if not exists public.malhas_uf (
  uf text primary key,
  geojson jsonb not null,
  atualizado_em timestamptz not null default now()
);

create table if not exists public.unidades_vacinacao (
  id bigserial primary key,
  codigo_ibge text,
  municipio text not null,
  nome text not null,
  endereco text not null default '',
  telefone text not null default '',
  horario text not null default ''
);

-- Segurança (RLS): leitura pública somente para dados agregados/institucionais.
-- Escritas são feitas apenas pelo script Python com a SUPABASE_SERVICE_ROLE_KEY.
alter table public.calendario_vacinal enable row level security;
alter table public.municipios_ibge enable row level security;
alter table public.vacinacao_agregada enable row level security;
alter table public.malhas_uf enable row level security;
alter table public.unidades_vacinacao enable row level security;

drop policy if exists "Leitura publica calendario" on public.calendario_vacinal;
create policy "Leitura publica calendario"
  on public.calendario_vacinal for select
  to anon, authenticated
  using (true);

drop policy if exists "Leitura publica municipios" on public.municipios_ibge;
create policy "Leitura publica municipios"
  on public.municipios_ibge for select
  to anon, authenticated
  using (true);

drop policy if exists "Leitura publica vacinacao" on public.vacinacao_agregada;
create policy "Leitura publica vacinacao"
  on public.vacinacao_agregada for select
  to anon, authenticated
  using (true);

drop policy if exists "Leitura publica malhas" on public.malhas_uf;
create policy "Leitura publica malhas"
  on public.malhas_uf for select
  to anon, authenticated
  using (true);

drop policy if exists "Leitura publica unidades" on public.unidades_vacinacao;
create policy "Leitura publica unidades"
  on public.unidades_vacinacao for select
  to anon, authenticated
  using (true);

-- Permissões de acesso às tabelas e sequências (necessárias para PostgREST / API keys)
grant usage on schema public to anon, authenticated, service_role;

grant select on
  public.calendario_vacinal,
  public.municipios_ibge,
  public.vacinacao_agregada,
  public.malhas_uf,
  public.unidades_vacinacao
to anon, authenticated;

grant all privileges on
  public.calendario_vacinal,
  public.municipios_ibge,
  public.vacinacao_agregada,
  public.malhas_uf,
  public.unidades_vacinacao
to service_role;

grant usage, select on all sequences in schema public to service_role;
