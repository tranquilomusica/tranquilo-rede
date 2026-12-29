-- Rede Tranquilo — banco de contas, inscrições e prontidão.
-- Rode este arquivo inteiro no SQL Editor do Supabase (uma vez). É idempotente: pode rodar de novo.
--
-- Perfis: artista e casa se cadastram sozinhos; equipe e adm são definidos pela administração.
-- Toda regra de acesso está nas políticas (RLS) abaixo: o navegador só consegue ler e gravar o que a política permite.


-- ---------- tipos ----------
do $$ begin
  create type tipo_perfil as enum ('artista', 'casa', 'equipe', 'adm');
exception when duplicate_object then null; end $$;
do $$ begin
  create type status_inscricao as enum ('rascunho', 'em_curadoria', 'ajustes', 'aprovada', 'reprovada_pre', 'reprovada');
exception when duplicate_object then null; end $$;
do $$ begin
  create type status_casa as enum ('rascunho', 'incompleto', 'em_analise', 'ajustes', 'habilitada', 'suspensa');
exception when duplicate_object then null; end $$;

-- ---------- tabelas ----------
create table if not exists perfis (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  nome text not null default '',
  tipo tipo_perfil not null default 'artista',
  whatsapp text,
  codigo_acesso text,          -- código do pacote de métricas vinculado (artista/casa/equipe/adm)
  vinculo_nome text,           -- nome da artista ou casa no Notion ao qual a conta foi vinculada
  criado_em timestamptz not null default now()
);

-- E-mails que viram administração automaticamente ao criar a conta.
create table if not exists admins_iniciais (email text primary key);

create table if not exists inscricoes_artistas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references perfis (id) on delete cascade,
  dados jsonb not null default '{}'::jsonb,   -- respostas do formulário
  status status_inscricao not null default 'rascunho',
  score int,
  faixa text,                                  -- Prioridade / Avaliar / Abaixo do corte
  score_detalhe jsonb,
  alertas jsonb,
  parecer text,                                -- mensagem da curadoria para a artista
  nota_interna text,                           -- só a equipe vê
  avaliado_por uuid references perfis (id),
  avaliado_em timestamptz,
  enviado_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists cadastros_casas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references perfis (id) on delete cascade,
  dados jsonb not null default '{}'::jsonb,
  ja_parceira boolean not null default false,
  notion_casa_id text,                         -- quando a casa já existe no Notion
  status status_casa not null default 'rascunho',
  pendencias jsonb,                            -- bloqueios de habilitação / de match
  classificacao text check (classificacao in ('confiavel', 'desenvolvimento', 'correcao', 'suspenso')),
  parecer text,
  nota_interna text,
  avaliado_por uuid references perfis (id),
  avaliado_em timestamptz,
  enviado_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

-- Itens de "próximos passos" marcados por artista ou casa em cada data (evento do Notion).
create table if not exists checklist (
  user_id uuid not null references perfis (id) on delete cascade,
  evento_id text not null,
  item text not null,
  feito boolean not null default true,
  nota text,
  atualizado_em timestamptz not null default now(),
  primary key (user_id, evento_id, item)
);

-- Registro da noite pela casa: público, ocorrências e exceções (método V0.1, seções 16 e 17).
create table if not exists registros_noite (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references perfis (id) on delete cascade,
  evento_id text not null,
  publico int,
  ocorrencia text,
  gravidade text check (gravidade in ('ordinaria', 'excecao')),
  como_resolveu text,
  criado_em timestamptz not null default now()
);

-- Códigos dos pacotes de equipe e adm, para quem entra por e-mail ver as métricas.
create table if not exists chaves_internas (
  tipo tipo_perfil primary key,
  codigo text not null
);

-- ---------- funções de apoio ----------
create or replace function eh_equipe() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis where id = auth.uid() and tipo in ('equipe', 'adm'));
$$;

create or replace function eh_adm() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis where id = auth.uid() and tipo = 'adm');
$$;

-- Cria o perfil quando alguém cria a conta. O tipo pedido no cadastro só vale para artista/casa.
-- (Versão final desta função na seção v2, no fim do arquivo.)
create or replace function novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pedido text := coalesce(new.raw_user_meta_data ->> 'tipo', 'artista');
begin
  insert into perfis (id, email, nome, tipo)
  values (
    new.id, lower(new.email), coalesce(new.raw_user_meta_data ->> 'nome', ''),
    case
      when exists (select 1 from admins_iniciais where email = lower(new.email)) then 'adm'::tipo_perfil
      when pedido = 'casa' then 'casa'::tipo_perfil
      else 'artista'::tipo_perfil
    end
  ) on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists ao_criar_usuario on auth.users;
create trigger ao_criar_usuario after insert on auth.users for each row execute function novo_usuario();

-- Quem não é adm não muda o próprio tipo nem o vínculo.
create or replace function proteger_perfil() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Aplicação de convite (feita pelo próprio banco, ver aplicar_convite) pode trocar tipo e vínculo.
  if current_setting('tq.sistema', true) = '1' then return new; end if;
  if not eh_adm() then
    new.tipo := old.tipo;
    new.email := old.email;
    if new.codigo_acesso is distinct from old.codigo_acesso and old.codigo_acesso is not null then
      new.codigo_acesso := old.codigo_acesso;   -- uma vez vinculada, só a adm troca
      new.vinculo_nome := old.vinculo_nome;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists antes_perfil on perfis;
create trigger antes_perfil before update on perfis for each row execute function proteger_perfil();

-- ---------- pré-curadoria automática ----------
-- Mesma regra do arquivo src/conta.js (função preCuradoria). Se mudar aqui, mude lá.
create or replace function pre_curadoria(d jsonb, cidades_rede text[] default array[
  'São Paulo','Belo Horizonte','Rio de Janeiro','Brasília','Curitiba','Florianópolis','Porto Alegre',
  'Campinas','Santos','Santo André','Sorocaba','Itajaí','Salvador','Recife']) returns jsonb
language plpgsql immutable as $$
declare
  ouvintes int := coalesce(nullif(d ->> 'ouvintes_mensais', '')::int, 0);
  seguidores int := coalesce(nullif(d ->> 'seguidores_instagram', '')::int, 0);
  links int := (case when coalesce(d ->> 'spotify', '') <> '' then 1 else 0 end)
             + (case when coalesce(d ->> 'youtube', '') <> '' then 1 else 0 end)
             + (case when coalesce(d ->> 'outro_link', '') <> '' then 1 else 0 end);
  integrantes int := coalesce(nullif(d ->> 'integrantes', '')::int, 1);
  cache int := coalesce(nullif(d ->> 'cache_minimo', '')::int, 0);
  cidades_ok int := 0;
  completude int := 0; tracao int := 0; tecnica int := 0; circulacao int := 0; condicoes int := 0;
  total int; faixa text; alertas jsonb := '[]'::jsonb;
begin
  -- Completude (20)
  if length(coalesce(d ->> 'release', '')) >= 200 then completude := completude + 5; end if;
  if coalesce(d ->> 'foto', '') <> '' then completude := completude + 5; end if;
  if links >= 2 then completude := completude + 5; end if;
  if coalesce(d ->> 'contato_producao', '') <> '' then completude := completude + 5; end if;
  -- Tração (35)
  tracao := case when ouvintes >= 50000 then 20 when ouvintes >= 10000 then 15 when ouvintes >= 2000 then 10 when ouvintes >= 500 then 5 else 0 end
          + case when seguidores >= 20000 then 15 when seguidores >= 5000 then 10 when seguidores >= 1000 then 5 else 0 end;
  -- Compatibilidade técnica (20) — V0.1, seção 7
  tecnica := case d ->> 'rider_tipo' when 'circulavel' then 20 when 'condicionado' then 10 when 'especial' then 3 else 0 end;
  -- Circulação (15): cidades de interesse que já estão na rede
  select count(*) into cidades_ok
  from jsonb_array_elements_text(coalesce(d -> 'cidades_interesse', '[]'::jsonb)) c
  where c = any (cidades_rede);
  circulacao := least(15, cidades_ok * 5);
  -- Condições (10)
  condicoes := case when (d ->> 'aceita_bonus') = 'true' then 10 when cache > 0 and cache <= 800 then 5 else 0 end;

  total := completude + tracao + tecnica + circulacao + condicoes;
  faixa := case when total >= 65 then 'Prioridade' when total >= 40 then 'Avaliar' else 'Abaixo do corte' end;

  if links = 0 then alertas := alertas || '["Sem link de áudio ou vídeo"]'::jsonb; end if;
  if integrantes > 5 then alertas := alertas || '["Formação com mais de 5 pessoas: rota condicionada"]'::jsonb; end if;
  if d ->> 'rider_tipo' = 'especial' then alertas := alertas || '["Rider de produção especial"]'::jsonb; end if;
  if cache > 1500 then alertas := alertas || '["Cachê mínimo acima de R$ 1.500"]'::jsonb; end if;
  if cidades_ok = 0 then alertas := alertas || '["Nenhuma cidade de interesse na rede atual"]'::jsonb; end if;

  return jsonb_build_object(
    'score', total, 'faixa', faixa, 'alertas', alertas,
    'detalhe', jsonb_build_object('completude', completude, 'tracao', tracao, 'tecnica', tecnica, 'circulacao', circulacao, 'condicoes', condicoes)
  );
end $$;

-- Transições permitidas para a própria artista: rascunho/ajustes → em_curadoria (envio).
-- O score é sempre calculado aqui, no servidor; o que vem do navegador é ignorado.
create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    if new.status is distinct from old.status then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    end if;
    return new;
  end if;
  -- daqui para baixo: a própria artista
  if tg_op = 'UPDATE' then
    if old.status not in ('rascunho', 'ajustes') then
      raise exception 'Inscrição em análise: aguarde o retorno da curadoria.';
    end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
  else
    new.parecer := null; new.nota_interna := null;
  end if;
  if new.status not in ('rascunho', 'em_curadoria') then
    new.status := coalesce(old.status, 'rascunho');
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status = 'em_curadoria' then new.enviado_em := now(); end if;
  return new;
end $$;
drop trigger if exists trg_inscricao on inscricoes_artistas;
create trigger trg_inscricao before insert or update on inscricoes_artistas for each row execute function antes_inscricao();

-- ---------- habilitação mínima de casas (V0.1, seção 8) ----------
create or replace function pendencias_casa(d jsonb) returns jsonb
language plpgsql immutable as $$
declare hab jsonb := '[]'::jsonb; mat jsonb := '[]'::jsonb; enr jsonb := '[]'::jsonb;
begin
  -- Bloqueia habilitação
  if coalesce(d ->> 'responsavel', '') = '' then hab := hab || '["Responsável local"]'; end if;
  if coalesce(d ->> 'whatsapp', '') = '' then hab := hab || '["WhatsApp do responsável"]'; end if;
  if coalesce(d ->> 'endereco', '') = '' or coalesce(d ->> 'cidade', '') = '' then hab := hab || '["Endereço e cidade"]'; end if;
  if coalesce(nullif(d ->> 'capacidade', '')::int, 0) <= 0 then hab := hab || '["Capacidade de público"]'; end if;
  if coalesce(d ->> 'som', '') in ('', 'nao_tem') then hab := hab || '["Como resolve o som (PA próprio ou parceiro técnico)"]'; end if;
  if (d ->> 'aceite_responsabilidades') is distinct from 'true' then hab := hab || '["Aceite da matriz de responsabilidades da casa"]'; end if;
  -- Bloqueia determinado match
  if coalesce(d ->> 'palco', '') = '' then mat := mat || '["Medidas do palco"]'; end if;
  if coalesce(d ->> 'microfones', '') = '' then mat := mat || '["Microfones e DIs disponíveis"]'; end if;
  if coalesce(d ->> 'luz', '') = '' then mat := mat || '["Luz (frontal para rosto)"]'; end if;
  if coalesce(d ->> 'restricoes', '') = '' then mat := mat || '["Restrições de horário e volume"]'; end if;
  if coalesce(d ->> 'camarim', '') = '' then mat := mat || '["Camarim"]'; end if;
  -- Enriquecimento
  if coalesce(d ->> 'backline', '') = '' then enr := enr || '["Backline"]'; end if;
  if coalesce(d ->> 'acessibilidade', '') = '' then enr := enr || '["Acessibilidade"]'; end if;
  if coalesce(d ->> 'instagram', '') = '' then enr := enr || '["Instagram"]'; end if;
  if coalesce(d ->> 'como_chegar', '') = '' then enr := enr || '["Como chegar (transporte e estacionamento)"]'; end if;
  return jsonb_build_object('habilitacao', hab, 'match', mat, 'enriquecimento', enr);
end $$;

create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    if old.status in ('habilitada', 'suspensa') then new.status := old.status;   -- só atualiza o cadastro
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_casa on cadastros_casas;
create trigger trg_casa before insert or update on cadastros_casas for each row execute function antes_casa();

-- ---------- permissões (RLS) ----------
alter table perfis enable row level security;
alter table inscricoes_artistas enable row level security;
alter table cadastros_casas enable row level security;
alter table checklist enable row level security;
alter table registros_noite enable row level security;
alter table chaves_internas enable row level security;
alter table admins_iniciais enable row level security;

drop policy if exists perfil_ler on perfis;
create policy perfil_ler on perfis for select using (id = auth.uid() or eh_equipe());
drop policy if exists perfil_editar on perfis;
create policy perfil_editar on perfis for update using (id = auth.uid() or eh_adm());

drop policy if exists insc_ler on inscricoes_artistas;
create policy insc_ler on inscricoes_artistas for select using (user_id = auth.uid() or eh_equipe());
drop policy if exists insc_criar on inscricoes_artistas;
create policy insc_criar on inscricoes_artistas for insert with check (user_id = auth.uid() and exists (select 1 from perfis where id = auth.uid() and tipo = 'artista'));
drop policy if exists insc_editar on inscricoes_artistas;
create policy insc_editar on inscricoes_artistas for update using (user_id = auth.uid() or eh_equipe());

drop policy if exists casa_ler on cadastros_casas;
create policy casa_ler on cadastros_casas for select using (user_id = auth.uid() or eh_equipe());
drop policy if exists casa_criar on cadastros_casas;
create policy casa_criar on cadastros_casas for insert with check (user_id = auth.uid() and exists (select 1 from perfis where id = auth.uid() and tipo = 'casa'));
drop policy if exists casa_editar on cadastros_casas;
create policy casa_editar on cadastros_casas for update using (user_id = auth.uid() or eh_equipe());

drop policy if exists chk_ler on checklist;
create policy chk_ler on checklist for select using (user_id = auth.uid() or eh_equipe());
drop policy if exists chk_gravar on checklist;
create policy chk_gravar on checklist for insert with check (user_id = auth.uid());
drop policy if exists chk_editar on checklist;
create policy chk_editar on checklist for update using (user_id = auth.uid());
drop policy if exists chk_apagar on checklist;
create policy chk_apagar on checklist for delete using (user_id = auth.uid());

drop policy if exists reg_ler on registros_noite;
create policy reg_ler on registros_noite for select using (user_id = auth.uid() or eh_equipe());
drop policy if exists reg_gravar on registros_noite;
create policy reg_gravar on registros_noite for insert with check (user_id = auth.uid());

drop policy if exists chave_ler on chaves_internas;
create policy chave_ler on chaves_internas for select using (
  (tipo = 'equipe' and eh_equipe()) or (tipo = 'adm' and eh_adm()));

grant usage on schema public to anon, authenticated;
grant select, update on perfis to authenticated;
grant select, insert, update on inscricoes_artistas, cadastros_casas to authenticated;
grant select, insert, update, delete on checklist to authenticated;
grant select, insert on registros_noite to authenticated;
grant select on chaves_internas to authenticated;
grant execute on function pre_curadoria(jsonb, text[]), pendencias_casa(jsonb), eh_equipe(), eh_adm() to authenticated;

-- =====================================================================
-- v2: convites, primeiro acesso (tutorial e senha) e "me avise na minha cidade"
-- =====================================================================
alter table perfis add column if not exists tutorial_visto_em timestamptz;
alter table perfis add column if not exists senha_definida boolean not null default true;

-- Convite feito pela equipe: e-mail já ligado a um perfil e, opcionalmente, a uma artista ou casa da rede.
-- O vínculo só é aplicado quando a pessoa confirma o e-mail (clicando no link), nunca antes.
create table if not exists convites (
  email text primary key check (email = lower(email)),
  tipo tipo_perfil not null,
  nome text not null default '',
  whatsapp text,
  codigo_acesso text,
  vinculo_nome text,
  criado_por uuid references perfis (id) on delete set null,
  criado_em timestamptz not null default now(),
  aceito_em timestamptz,
  tutorial_enviado_em timestamptz
);

create or replace function aplicar_convite(uid uuid, mail text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c convites;
begin
  select * into c from convites where email = lower(mail) and aceito_em is null;
  if not found then return false; end if;
  perform set_config('tq.sistema', '1', true);
  update perfis p set
    tipo = c.tipo,
    nome = case when coalesce(p.nome, '') = '' then c.nome else p.nome end,
    whatsapp = coalesce(p.whatsapp, c.whatsapp),
    codigo_acesso = coalesce(c.codigo_acesso, p.codigo_acesso),
    vinculo_nome = coalesce(c.vinculo_nome, p.vinculo_nome)
  where p.id = uid;
  perform set_config('tq.sistema', '', true);
  update convites set aceito_em = now() where email = c.email;
  return true;
end $$;
-- Só o próprio banco chama esta função.
revoke all on function aplicar_convite(uuid, text) from public, anon, authenticated;

-- Perfil criado no cadastro; se o e-mail já chega confirmado (link de convite), o convite vale na hora.
create or replace function novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pedido text := coalesce(new.raw_user_meta_data ->> 'tipo', 'artista');
begin
  insert into perfis (id, email, nome, tipo, senha_definida)
  values (
    new.id, lower(new.email), coalesce(new.raw_user_meta_data ->> 'nome', ''),
    case
      when exists (select 1 from admins_iniciais where email = lower(new.email)) then 'adm'::tipo_perfil
      when pedido = 'casa' then 'casa'::tipo_perfil
      else 'artista'::tipo_perfil
    end,
    coalesce(new.encrypted_password, '') <> ''
  ) on conflict (id) do nothing;
  if new.email_confirmed_at is not null then perform aplicar_convite(new.id, new.email); end if;
  return new;
end $$;

create or replace function ao_confirmar_email() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    perform aplicar_convite(new.id, new.email);
  end if;
  return new;
end $$;
drop trigger if exists ao_confirmar_usuario on auth.users;
create trigger ao_confirmar_usuario after update on auth.users for each row execute function ao_confirmar_email();

-- Para quem já tinha conta antes do convite: aplica ao entrar, se o e-mail estiver confirmado.
create or replace function reivindicar_convite() returns boolean
language plpgsql security definer set search_path = public as $$
declare u record;
begin
  select id, email, email_confirmed_at into u from auth.users where id = auth.uid();
  if u.id is null or u.email_confirmed_at is null then return false; end if;
  return aplicar_convite(u.id, u.email);
end $$;

alter table convites enable row level security;
drop policy if exists conv_ler on convites;
create policy conv_ler on convites for select using (eh_equipe());
drop policy if exists conv_criar on convites;
create policy conv_criar on convites for insert with check (eh_adm() or (eh_equipe() and tipo in ('artista', 'casa')));
drop policy if exists conv_editar on convites;
create policy conv_editar on convites for update using (eh_equipe()) with check (eh_adm() or (eh_equipe() and tipo in ('artista', 'casa')));
drop policy if exists conv_apagar on convites;
create policy conv_apagar on convites for delete using (eh_equipe() and aceito_em is null);

-- "Me avise de shows na minha cidade": qualquer visitante deixa o contato; só a equipe lê.
create table if not exists avisos_cidade (
  id uuid primary key default gen_random_uuid(),
  cidade text not null check (length(cidade) between 2 and 60),
  contato text not null check (length(contato) between 5 and 120),
  canal text not null check (canal in ('email', 'whatsapp')),
  consentimento boolean not null check (consentimento),
  criado_em timestamptz not null default now()
);
create unique index if not exists avisos_unico on avisos_cidade (lower(cidade), lower(contato));
alter table avisos_cidade enable row level security;
drop policy if exists aviso_criar on avisos_cidade;
create policy aviso_criar on avisos_cidade for insert with check (consentimento);
drop policy if exists aviso_ler on avisos_cidade;
create policy aviso_ler on avisos_cidade for select using (eh_equipe());
drop policy if exists aviso_apagar on avisos_cidade;
create policy aviso_apagar on avisos_cidade for delete using (eh_adm());

grant select, insert, update, delete on convites to authenticated;
grant insert on avisos_cidade to anon, authenticated;
grant select, delete on avisos_cidade to authenticated;
revoke all on function reivindicar_convite() from public, anon;
grant execute on function reivindicar_convite() to authenticated;

-- =====================================================================
-- v3: correções do QA de 21/10/2026 (backend e segurança). Idempotente.
-- =====================================================================

-- Números vindos do formulário: espelha parseInt do navegador (até 9 dígitos) e nunca derruba o salvamento.
create or replace function int_seguro(v text) returns int
language sql immutable set search_path = public as $$
  select coalesce(nullif(substring(coalesce(v, '') from '^\s*(-?\d{1,9})'), '')::int, 0)
$$;

create or replace function pre_curadoria(d jsonb, cidades_rede text[] default array[
  'São Paulo','Belo Horizonte','Rio de Janeiro','Brasília','Curitiba','Florianópolis','Porto Alegre',
  'Campinas','Santos','Santo André','Sorocaba','Itajaí','Salvador','Recife']) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  ouvintes int := int_seguro(d ->> 'ouvintes_mensais');
  seguidores int := int_seguro(d ->> 'seguidores_instagram');
  links int := (case when coalesce(d ->> 'spotify', '') <> '' then 1 else 0 end)
             + (case when coalesce(d ->> 'youtube', '') <> '' then 1 else 0 end)
             + (case when coalesce(d ->> 'outro_link', '') <> '' then 1 else 0 end);
  integrantes int := case when coalesce(d ->> 'integrantes', '') = '' then 1 else int_seguro(d ->> 'integrantes') end;
  cache int := int_seguro(d ->> 'cache_minimo');
  cidades jsonb := case when jsonb_typeof(d -> 'cidades_interesse') = 'array' then d -> 'cidades_interesse' else '[]'::jsonb end;
  cidades_ok int := 0;
  completude int := 0; tracao int := 0; tecnica int := 0; circulacao int := 0; condicoes int := 0;
  total int; faixa text; alertas jsonb := '[]'::jsonb;
begin
  if length(coalesce(d ->> 'release', '')) >= 200 then completude := completude + 5; end if;
  if coalesce(d ->> 'foto', '') <> '' then completude := completude + 5; end if;
  if links >= 2 then completude := completude + 5; end if;
  if coalesce(d ->> 'contato_producao', '') <> '' then completude := completude + 5; end if;
  tracao := case when ouvintes >= 50000 then 20 when ouvintes >= 10000 then 15 when ouvintes >= 2000 then 10 when ouvintes >= 500 then 5 else 0 end
          + case when seguidores >= 20000 then 15 when seguidores >= 5000 then 10 when seguidores >= 1000 then 5 else 0 end;
  tecnica := case d ->> 'rider_tipo' when 'circulavel' then 20 when 'condicionado' then 10 when 'especial' then 3 else 0 end;
  select count(*) into cidades_ok from jsonb_array_elements(cidades) c
  where jsonb_typeof(c) = 'string' and c #>> '{}' = any (cidades_rede);
  circulacao := least(15, cidades_ok * 5);
  condicoes := case when (d ->> 'aceita_bonus') = 'true' then 10 when cache > 0 and cache <= 800 then 5 else 0 end;
  total := completude + tracao + tecnica + circulacao + condicoes;
  faixa := case when total >= 65 then 'Prioridade' when total >= 40 then 'Avaliar' else 'Abaixo do corte' end;
  if links = 0 then alertas := alertas || '["Sem link de áudio ou vídeo"]'::jsonb; end if;
  if integrantes > 5 then alertas := alertas || '["Formação com mais de 5 pessoas: rota condicionada"]'::jsonb; end if;
  if d ->> 'rider_tipo' = 'especial' then alertas := alertas || '["Rider de produção especial"]'::jsonb; end if;
  if cache > 1500 then alertas := alertas || '["Cachê mínimo acima de R$ 1.500"]'::jsonb; end if;
  if cidades_ok = 0 then alertas := alertas || '["Nenhuma cidade de interesse na rede atual"]'::jsonb; end if;
  return jsonb_build_object(
    'score', total, 'faixa', faixa, 'alertas', alertas,
    'detalhe', jsonb_build_object('completude', completude, 'tracao', tracao, 'tecnica', tecnica, 'circulacao', circulacao, 'condicoes', condicoes)
  );
end $$;

create or replace function pendencias_casa(d jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare hab jsonb := '[]'::jsonb; mat jsonb := '[]'::jsonb; enr jsonb := '[]'::jsonb;
begin
  if coalesce(d ->> 'responsavel', '') = '' then hab := hab || '["Responsável local"]'; end if;
  if coalesce(d ->> 'whatsapp', '') = '' then hab := hab || '["WhatsApp do responsável"]'; end if;
  if coalesce(d ->> 'endereco', '') = '' or coalesce(d ->> 'cidade', '') = '' then hab := hab || '["Endereço e cidade"]'; end if;
  if int_seguro(d ->> 'capacidade') <= 0 then hab := hab || '["Capacidade de público"]'; end if;
  if coalesce(d ->> 'som', '') in ('', 'nao_tem') then hab := hab || '["Como resolve o som (PA próprio ou parceiro técnico)"]'; end if;
  if (d ->> 'aceite_responsabilidades') is distinct from 'true' then hab := hab || '["Aceite da matriz de responsabilidades da casa"]'; end if;
  if coalesce(d ->> 'palco', '') = '' then mat := mat || '["Medidas do palco"]'; end if;
  if coalesce(d ->> 'microfones', '') = '' then mat := mat || '["Microfones e DIs disponíveis"]'; end if;
  if coalesce(d ->> 'luz', '') = '' then mat := mat || '["Luz (frontal para rosto)"]'; end if;
  if coalesce(d ->> 'restricoes', '') = '' then mat := mat || '["Restrições de horário e volume"]'; end if;
  if coalesce(d ->> 'camarim', '') = '' then mat := mat || '["Camarim"]'; end if;
  if coalesce(d ->> 'backline', '') = '' then enr := enr || '["Backline"]'; end if;
  if coalesce(d ->> 'acessibilidade', '') = '' then enr := enr || '["Acessibilidade"]'; end if;
  if coalesce(d ->> 'instagram', '') = '' then enr := enr || '["Instagram"]'; end if;
  if coalesce(d ->> 'como_chegar', '') = '' then enr := enr || '["Como chegar (transporte e estacionamento)"]'; end if;
  return jsonb_build_object('habilitacao', hab, 'match', mat, 'enriquecimento', enr);
end $$;

-- Perfil: vínculo só muda de vazio para um código (ou pela adm); a última adm não se rebaixa.
create or replace function proteger_perfil() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('tq.sistema', true) = '1' then return new; end if;
  if not eh_adm() then
    new.tipo := old.tipo;
    new.email := old.email;
    if old.codigo_acesso is not null or new.codigo_acesso is not distinct from old.codigo_acesso then
      new.codigo_acesso := old.codigo_acesso;
      new.vinculo_nome := old.vinculo_nome;
    end if;
  elsif old.tipo = 'adm' and new.tipo <> 'adm' and (select count(*) from perfis where tipo = 'adm') <= 1 then
    raise exception 'Esta é a última conta de administração: promova outra pessoa antes.';
  end if;
  return new;
end $$;

-- Inscrição: datas e avaliação vêm só do banco; a equipe avalia, mas não reescreve dados nem score.
create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    new.user_id := old.user_id; new.dados := old.dados; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    new.score := old.score; new.faixa := old.faixa; new.score_detalhe := old.score_detalhe; new.alertas := old.alertas;
    if new.status is distinct from old.status then new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status not in ('rascunho', 'ajustes') then
      raise exception 'Inscrição em análise: aguarde o retorno da curadoria.';
    end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
  else
    new.parecer := null; new.nota_interna := null; new.avaliado_por := null; new.avaliado_em := null;
    new.criado_em := now(); new.enviado_em := null;
  end if;
  if new.status not in ('rascunho', 'em_curadoria') then
    new.status := coalesce(old.status, 'rascunho');
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status = 'em_curadoria' then new.enviado_em := now(); end if;
  return new;
end $$;

create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    new.user_id := old.user_id; new.dados := old.dados; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    if old.status in ('habilitada', 'suspensa') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

-- Adm da lista inicial só depois de confirmar o e-mail (ninguém "ocupa" o e-mail antes do dono).
create or replace function novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pedido text := coalesce(new.raw_user_meta_data ->> 'tipo', 'artista');
begin
  insert into perfis (id, email, nome, tipo, senha_definida)
  values (
    new.id, lower(new.email), coalesce(new.raw_user_meta_data ->> 'nome', ''),
    case
      when new.email_confirmed_at is not null and exists (select 1 from admins_iniciais where email = lower(new.email)) then 'adm'::tipo_perfil
      when pedido = 'casa' then 'casa'::tipo_perfil
      else 'artista'::tipo_perfil
    end,
    coalesce(new.encrypted_password, '') <> ''
  ) on conflict (id) do nothing;
  if new.email_confirmed_at is not null then perform aplicar_convite(new.id, new.email); end if;
  return new;
end $$;

create or replace function ao_confirmar_email() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    if exists (select 1 from admins_iniciais where email = lower(new.email)) then
      perform set_config('tq.sistema', '1', true);
      update perfis set tipo = 'adm' where id = new.id;
      perform set_config('tq.sistema', '', true);
    end if;
    perform aplicar_convite(new.id, new.email);
  end if;
  return new;
end $$;

-- Convite para equipe/adm não carrega vínculo de artista/casa; convite da equipe nunca rebaixa equipe/adm.
create or replace function aplicar_convite(uid uuid, mail text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c convites; atual tipo_perfil;
begin
  select * into c from convites where email = lower(mail) and aceito_em is null;
  if not found then return false; end if;
  select tipo into atual from perfis where id = uid;
  if atual in ('equipe', 'adm') and not exists (select 1 from perfis where id = c.criado_por and tipo = 'adm') then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  perform set_config('tq.sistema', '1', true);
  update perfis p set
    tipo = c.tipo,
    nome = case when coalesce(p.nome, '') = '' then c.nome else p.nome end,
    whatsapp = coalesce(p.whatsapp, c.whatsapp),
    codigo_acesso = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.codigo_acesso, p.codigo_acesso) end,
    vinculo_nome = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.vinculo_nome, p.vinculo_nome) end
  where p.id = uid;
  perform set_config('tq.sistema', '', true);
  update convites set aceito_em = now() where email = c.email;
  return true;
end $$;
revoke all on function aplicar_convite(uuid, text) from public, anon, authenticated;

alter table convites alter column criado_por set default auth.uid();
drop policy if exists conv_criar on convites;
create policy conv_criar on convites for insert with check (
  criado_por = auth.uid() and (eh_adm() or (eh_equipe() and tipo in ('artista', 'casa')
    and not exists (select 1 from perfis p where p.email = convites.email and p.tipo in ('equipe', 'adm'))))
);
drop policy if exists conv_editar on convites;
create policy conv_editar on convites for update
  using (eh_adm() or (eh_equipe() and tipo in ('artista', 'casa') and aceito_em is null))
  with check (eh_adm() or (eh_equipe() and tipo in ('artista', 'casa') and aceito_em is null
    and not exists (select 1 from perfis p where p.email = convites.email and p.tipo in ('equipe', 'adm'))));

-- "Me avise": sem duplicata por espaço, formato do contato conferido, data do banco e freio contra enxurrada.
drop index if exists avisos_unico;
create unique index if not exists avisos_unico_v3 on avisos_cidade (lower(btrim(cidade)), lower(btrim(contato)));
alter table avisos_cidade drop constraint if exists aviso_contato_formato;
alter table avisos_cidade add constraint aviso_contato_formato check (
  (canal = 'email' and contato ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') or (canal = 'whatsapp' and contato ~ '^[0-9]{10,13}$')) not valid;
create or replace function antes_aviso() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.id := gen_random_uuid(); new.criado_em := now();
  new.cidade := btrim(new.cidade); new.contato := lower(btrim(new.contato));
  if (select count(*) from avisos_cidade where criado_em > now() - interval '1 minute') >= 30 then
    raise exception 'Muitos pedidos agora. Tente de novo em instantes.';
  end if;
  return new;
end $$;
drop trigger if exists trg_aviso on avisos_cidade;
create trigger trg_aviso before insert on avisos_cidade for each row execute function antes_aviso();

-- Registro da noite: só casa, público não negativo.
alter table registros_noite drop constraint if exists publico_nao_negativo;
alter table registros_noite add constraint publico_nao_negativo check (publico is null or publico >= 0) not valid;
drop policy if exists reg_gravar on registros_noite;
create policy reg_gravar on registros_noite for insert with check (
  user_id = auth.uid() and exists (select 1 from perfis where id = auth.uid() and tipo = 'casa'));

-- Privilégios: o Supabase concede tudo por padrão (inclusive TRUNCATE, que ignora RLS).
-- Tira tudo e devolve só o que o site usa.
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
grant select, update on perfis to authenticated;
grant select, insert, update on inscricoes_artistas, cadastros_casas to authenticated;
grant select, insert, update, delete on checklist to authenticated;
grant select, insert on registros_noite to authenticated;
grant select on chaves_internas to authenticated;
grant select, insert, update, delete on convites to authenticated;
grant insert on avisos_cidade to anon, authenticated;
grant select, delete on avisos_cidade to authenticated;
grant execute on function int_seguro(text) to anon, authenticated;

-- Registro da noite: um por casa e por noite; registrar de novo corrige o anterior.
create unique index if not exists registro_unico on registros_noite (user_id, evento_id);
drop policy if exists reg_corrigir on registros_noite;
create policy reg_corrigir on registros_noite for update using (user_id = auth.uid()) with check (user_id = auth.uid());
alter table registros_noite drop constraint if exists publico_teto;
alter table registros_noite add constraint publico_teto check (publico is null or publico <= 20000) not valid;
grant update on registros_noite to authenticated;

-- =====================================================================
-- v4: diário de uso (testes de 21/10/2026 em diante). Idempotente.
-- =====================================================================
-- Telas, cliques, mensagens e erros enviados pelo site (src/diario.js). Nunca o que a pessoa digita.
create table if not exists diario (
  id bigserial primary key,
  criado_em timestamptz not null default now(),
  sessao text not null check (length(sessao) between 6 and 40),
  user_id uuid,
  perfil text check (length(perfil) <= 40),
  acao text not null check (length(acao) <= 40),
  tela text check (length(tela) <= 80),
  detalhe jsonb check (pg_column_size(detalhe) < 4096),
  pagina text check (length(pagina) <= 200),
  navegador text check (length(navegador) <= 300),
  quando_cliente timestamptz
);
create index if not exists diario_quando on diario (criado_em);
create index if not exists diario_user on diario (user_id, criado_em);
create index if not exists diario_sessao on diario (sessao, criado_em);
alter table diario enable row level security;
create or replace function antes_diario() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.criado_em := now();
  new.user_id := auth.uid();   -- quem está logado vem do token, não do navegador
  if (select count(*) from diario where sessao = new.sessao and criado_em > now() - interval '1 minute') >= 300 then
    return null;               -- excesso de uma mesma aba: descarta em silêncio
  end if;
  return new;
end $$;
drop trigger if exists trg_diario on diario;
create trigger trg_diario before insert on diario for each row execute function antes_diario();
revoke all on function antes_diario() from public, anon, authenticated;
drop policy if exists diario_gravar on diario;
create policy diario_gravar on diario for insert with check (true);
drop policy if exists diario_ler on diario;
create policy diario_ler on diario for select using (eh_equipe());

-- Cópia dos registros do Supabase (erros de chamada, eventos de conta), que o serviço apaga em cerca de 1 dia.
create table if not exists diario_servidor (
  id text primary key,
  quando timestamptz not null,
  fonte text not null,
  status int,
  metodo text,
  caminho text,
  mensagem text,
  dados jsonb,
  copiado_em timestamptz not null default now()
);
create index if not exists diario_servidor_quando on diario_servidor (quando);
alter table diario_servidor enable row level security;
drop policy if exists diario_servidor_ler on diario_servidor;
create policy diario_servidor_ler on diario_servidor for select using (eh_equipe());

revoke all on diario, diario_servidor from anon, authenticated;
grant insert on diario to anon, authenticated;
grant select on diario, diario_servidor to authenticated;
grant usage on sequence diario_id_seq to anon, authenticated;

-- =====================================================================
-- v5: documentos da data, lembretes de prazo e configuração interna. Idempotente.
-- (Pasta de materiais no armazenamento: supabase/armazenamento.sql. Função: supabase/functions/lembretes.)
-- =====================================================================
create table if not exists documentos (
  id uuid primary key default gen_random_uuid(),
  evento_id text,
  user_id uuid references perfis (id) on delete cascade,
  tipo text not null check (tipo in ('contrato', 'modelo', 'outro')),
  titulo text not null check (length(titulo) between 2 and 120),
  url text not null check (url ~* '^https://' and length(url) <= 500),
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now()
);
create index if not exists documentos_user on documentos (user_id, evento_id);
alter table documentos enable row level security;
drop policy if exists documentos_ler on documentos;
create policy documentos_ler on documentos for select using (user_id = auth.uid() or user_id is null or eh_equipe());
drop policy if exists documentos_criar on documentos;
create policy documentos_criar on documentos for insert with check (eh_equipe() and criado_por = auth.uid());
drop policy if exists documentos_apagar on documentos;
create policy documentos_apagar on documentos for delete using (eh_equipe());
revoke all on documentos from anon, authenticated;
grant select, insert, delete on documentos to authenticated;

create table if not exists lembretes (
  user_id uuid not null,
  evento_id text not null,
  item text not null,
  momento text not null,
  enviado_em timestamptz not null default now(),
  situacao text not null,
  detalhe text,
  primary key (user_id, evento_id, item, momento)
);
alter table lembretes enable row level security;
drop policy if exists lembretes_ler on lembretes;
create policy lembretes_ler on lembretes for select using (eh_equipe());
revoke all on lembretes from anon, authenticated;
grant select on lembretes to authenticated;

-- Chave de disparo e liga/desliga dos lembretes: sem políticas, nenhuma conta lê.
create table if not exists config_interna (nome text primary key, valor text not null, atualizado_em timestamptz not null default now());
alter table config_interna enable row level security;
revoke all on config_interna from anon, authenticated;

-- =====================================================================
-- v6: correções da auditoria de segurança de 21/10/2026 (tests/seguranca.test.mjs). Idempotente.
-- =====================================================================
-- Convite feito pela equipe não muda o tipo nem troca o vínculo de quem já tinha conta de verdade
-- (vínculo, inscrição ou cadastro de casa). Isso continua sendo papel só da administração, em Pessoas.
create or replace function aplicar_convite(uid uuid, mail text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c convites; atual perfis; do_adm boolean;
begin
  select * into c from convites where email = lower(mail) and aceito_em is null;
  if not found then return false; end if;
  select * into atual from perfis where id = uid;
  do_adm := exists (select 1 from perfis where id = c.criado_por and tipo = 'adm');
  if not do_adm and (atual.tipo in ('equipe', 'adm') or atual.codigo_acesso is not null
      or (atual.tipo is distinct from c.tipo and (exists (select 1 from inscricoes_artistas where user_id = uid)
                                                  or exists (select 1 from cadastros_casas where user_id = uid)))) then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  perform set_config('tq.sistema', '1', true);
  update perfis p set
    tipo = c.tipo,
    nome = case when coalesce(p.nome, '') = '' then c.nome else p.nome end,
    whatsapp = coalesce(p.whatsapp, c.whatsapp),
    codigo_acesso = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.codigo_acesso, p.codigo_acesso) end,
    vinculo_nome = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.vinculo_nome, p.vinculo_nome) end
  where p.id = uid;
  perform set_config('tq.sistema', '', true);
  update convites set aceito_em = now() where email = c.email;
  return true;
end $$;
revoke all on function aplicar_convite(uuid, text) from public, anon, authenticated;

-- A equipe só apaga convites de artista ou casa ainda não aceitos (não os de equipe feitos pela adm).
drop policy if exists conv_apagar on convites;
create policy conv_apagar on convites for delete using (eh_adm() or (eh_equipe() and tipo in ('artista', 'casa') and aceito_em is null));

-- Pontuação, faixa e detalhe da pré-curadoria sempre calculados pelo banco a partir das respostas,
-- inclusive quando a equipe salva a decisão (ninguém grava texto livre nesses campos).
create or replace function calcular_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  return new;
end $$;
drop trigger if exists trg_inscricao_zcalculo on inscricoes_artistas;   -- "z": roda depois de trg_inscricao
create trigger trg_inscricao_zcalculo before insert or update on inscricoes_artistas for each row execute function calcular_inscricao();

-- Casa habilitada que apaga um dado mínimo volta para "faltam dados mínimos" até completar de novo.
create or replace function casa_rehabilitar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id = auth.uid() and new.status = 'habilitada' and jsonb_array_length(coalesce(new.pendencias -> 'habilitacao', '[]')) > 0 then
    new.status := 'incompleto';
  end if;
  return new;
end $$;
drop trigger if exists trg_casa_zhabilitacao on cadastros_casas;
create trigger trg_casa_zhabilitacao before update on cadastros_casas for each row execute function casa_rehabilitar();

-- Nota interna da curadoria e da habilitação: só a equipe lê. Antes ficava na mesma linha da inscrição ou do
-- cadastro, que a própria artista ou casa consegue ler inteira; agora fica numa tabela à parte.
create table if not exists notas_internas (
  alvo text not null check (alvo in ('insc', 'casa')),
  alvo_id uuid not null,
  nota text check (length(nota) <= 4000),
  autor uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  primary key (alvo, alvo_id)
);
alter table notas_internas enable row level security;
drop policy if exists nota_equipe on notas_internas;
create policy nota_equipe on notas_internas for all using (eh_equipe()) with check (eh_equipe());
grant select, insert, update, delete on notas_internas to authenticated;
insert into notas_internas (alvo, alvo_id, nota)
  select 'insc', id, nota_interna from inscricoes_artistas where coalesce(nota_interna, '') <> '' on conflict do nothing;
insert into notas_internas (alvo, alvo_id, nota)
  select 'casa', id, nota_interna from cadastros_casas where coalesce(nota_interna, '') <> '' on conflict do nothing;
-- A coluna antiga fica sempre vazia daqui para a frente.
create or replace function sem_nota_na_linha() returns trigger
language plpgsql as $$ begin new.nota_interna := null; return new; end $$;
alter table inscricoes_artistas disable trigger user;
alter table cadastros_casas disable trigger user;
update inscricoes_artistas set nota_interna = null where nota_interna is not null;
update cadastros_casas set nota_interna = null where nota_interna is not null;
alter table inscricoes_artistas enable trigger user;
alter table cadastros_casas enable trigger user;
drop trigger if exists trg_inscricao_znota on inscricoes_artistas;
create trigger trg_inscricao_znota before insert or update on inscricoes_artistas for each row execute function sem_nota_na_linha();
drop trigger if exists trg_casa_znota on cadastros_casas;
create trigger trg_casa_znota before insert or update on cadastros_casas for each row execute function sem_nota_na_linha();
-- ============================================================================================
-- v3 — Materiais, versões e ciência de leitura (Partner Hub, item A6)
-- Nome "materiais" para não colidir com "documentos" (anexos por data: contrato, rider etc.).
-- O conteúdo continua na fonte oficial (site do Bruno, Notion, Canva): aqui fica só o cadastro,
-- a versão vigente e quem declarou ciência de cada versão.
-- "Ciência" é declaração de leitura, NÃO é assinatura contratual: contratos seguem no fluxo jurídico.
-- Versões e ciências não são editáveis nem apagáveis por usuários: o histórico fica preservado.
-- ============================================================================================
create or replace function meu_tipo() returns tipo_perfil
language sql stable security definer set search_path = public as $$
  select tipo from perfis where id = auth.uid();
$$;

create table if not exists materiais (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,80}$'),
  titulo text not null check (length(titulo) between 3 and 160),
  area text not null default 'operacoes'
    check (area in ('marketing', 'operacoes', 'comercial', 'producao', 'gestao_praca', 'marca', 'bilheteria', 'geral')),
  funcao text,                 -- ex.: anfitriao, social_media, lideranca_local; vazio = todas
  etapa text check (etapa is null or etapa in ('pre', 'dia', 'pos', 'continuo')),
  tipo_material text not null default 'guia'
    check (tipo_material in ('guia', 'playbook', 'politica', 'termo', 'template', 'briefing', 'checklist', 'outro')),
  publico tipo_perfil[] not null default '{casa}',          -- quem pode ler (equipe e adm sempre leem)
  fonte_url text not null check (fonte_url ~ '^https://'),  -- onde o conteúdo é mantido
  fonte_tipo text not null default 'link' check (fonte_tipo in ('link', 'notion', 'site_bruno', 'canva', 'arquivo')),
  responsavel text,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table if not exists material_versoes (
  id uuid primary key default gen_random_uuid(),
  material_id uuid not null references materiais (id) on delete restrict,
  versao text not null check (length(versao) between 1 and 20),
  resumo text,                                   -- o que mudou nesta versão
  url text check (url is null or url ~ '^https://'),  -- link específico da versão, se a fonte tiver
  exige_ciencia boolean not null default false,
  publicada_em timestamptz not null default now(),
  publicada_por uuid references perfis (id),
  unique (material_id, versao)
);
create index if not exists versoes_material on material_versoes (material_id, publicada_em desc);

create table if not exists ciencias (
  versao_id uuid not null references material_versoes (id) on delete restrict,
  user_id uuid not null default auth.uid() references perfis (id) on delete cascade,
  evento_id text,                                -- opcional: ciência dada no contexto de uma data
  registrada_em timestamptz not null default now(),
  primary key (versao_id, user_id)
);

-- Versão vigente = a mais recente publicada de cada documento.
create or replace function versao_vigente(doc uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select id from material_versoes where material_id = doc order by publicada_em desc, id desc limit 1;
$$;

-- Quem publica e quando registra não vêm do navegador.
create or replace function carimbar_material_versao() returns trigger
language plpgsql security definer set search_path = public as $$
begin new.publicada_por := auth.uid(); new.publicada_em := clock_timestamp(); return new; end $$;
drop trigger if exists carimbo_material_versao on material_versoes;
create trigger carimbo_material_versao before insert on material_versoes for each row execute function carimbar_material_versao();

create or replace function carimbar_ciencia() returns trigger
language plpgsql security definer set search_path = public as $$
begin new.registrada_em := now(); return new; end $$;
drop trigger if exists carimbo_ciencia on ciencias;
create trigger carimbo_ciencia before insert on ciencias for each row execute function carimbar_ciencia();

alter table materiais enable row level security;
alter table material_versoes enable row level security;
alter table ciencias enable row level security;

drop policy if exists mat_ler on materiais;
create policy mat_ler on materiais for select using (eh_equipe() or (ativo and meu_tipo() = any (publico)));
drop policy if exists mat_criar on materiais;
create policy mat_criar on materiais for insert with check (eh_equipe());
drop policy if exists mat_editar on materiais;
create policy mat_editar on materiais for update using (eh_equipe()) with check (eh_equipe());

drop policy if exists ver_ler on material_versoes;
create policy ver_ler on material_versoes for select using (exists (select 1 from materiais d where d.id = material_id));
drop policy if exists ver_criar on material_versoes;
create policy ver_criar on material_versoes for insert with check (eh_equipe());

-- Ciência: só em nome próprio, só na versão vigente de um documento que a pessoa pode ler e que pede ciência.
drop policy if exists cie_ler on ciencias;
create policy cie_ler on ciencias for select using (user_id = auth.uid() or eh_equipe());
drop policy if exists cie_criar on ciencias;
create policy cie_criar on ciencias for insert with check (
  user_id = auth.uid()
  and exists (
    select 1 from material_versoes v join materiais d on d.id = v.material_id
    where v.id = versao_id and v.exige_ciencia and d.ativo and v.id = versao_vigente(d.id)
      and (eh_equipe() or meu_tipo() = any (d.publico))
  )
);

-- Pendências de ciência de quem está logado (respeita as políticas acima).
create or replace function minhas_ciencias_pendentes()
returns table (material_id uuid, slug text, titulo text, versao_id uuid, versao text, publicada_em timestamptz)
language sql stable security invoker set search_path = public as $$
  select d.id, d.slug, d.titulo, v.id, v.versao, v.publicada_em
  from materiais d join material_versoes v on v.id = versao_vigente(d.id)
  where d.ativo and v.exige_ciencia
    and not exists (select 1 from ciencias c where c.versao_id = v.id and c.user_id = auth.uid())
  order by v.publicada_em;
$$;

grant select, insert, update on materiais to authenticated;
grant select, insert on material_versoes, ciencias to authenticated;
revoke all on function minhas_ciencias_pendentes(), versao_vigente(uuid), meu_tipo() from public, anon;
grant execute on function minhas_ciencias_pendentes(), versao_vigente(uuid), meu_tipo() to authenticated;

-- ============================================================================================
-- v4 — Campanhas da casa com "feito" compartilhado (Partner Hub A7/C2)
-- O conteúdo da campanha é do Bruno (importado da página dele, sem alterá-la).
-- O Hub guarda só o andamento: quem marcou cada dia como feito e quando. Uma marcação vale
-- para toda a equipe da casa (não por aparelho) e a matriz acompanha.
-- ============================================================================================
-- A casa de quem está logado. Vale só o vínculo dado pela equipe num convite já aceito
-- (e-mail confirmado). O campo perfis.vinculo_nome NÃO é usado aqui: hoje ele pode ser
-- gravado pela própria conta (achado P02 em tests/seguranca.test.mjs).
-- Quando houver várias pessoas e casas por praça, só esta função muda.
create or replace function posso_casa(ref text) returns boolean
language sql stable security definer set search_path = public as $$
  select eh_equipe() or exists (
    select 1 from perfis p
      join auth.users u on u.id = p.id
      join convites c on c.email = lower(u.email)
    where p.id = auth.uid() and p.tipo = 'casa' and c.tipo = 'casa'
      and c.aceito_em is not null and u.email_confirmed_at is not null
      and c.vinculo_nome is not null and lower(c.vinculo_nome) = lower(ref)
  );
$$;

create table if not exists campanhas (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,80}$'),
  titulo text not null,
  casa_ref text not null,                 -- nome da casa (o mesmo do vínculo da conta)
  fonte_url text check (fonte_url is null or fonte_url ~ '^https://'),
  importada_em timestamptz not null default now(),
  importada_por uuid references perfis (id)
);

create table if not exists campanha_itens (
  id uuid primary key default gen_random_uuid(),
  campanha_id uuid not null references campanhas (id) on delete cascade,
  chave text not null,                    -- a mesma chave da página do Bruno (ex.: d1020)
  dia date not null,
  rotulo text,
  acoes jsonb not null default '[]',      -- canal, show, texto e links, como na página
  ativo boolean not null default true,    -- some da campanha quando o Bruno tira o dia
  unique (campanha_id, chave)
);

create table if not exists campanha_feitos (
  item_id uuid primary key references campanha_itens (id) on delete cascade,
  feito_por uuid not null default auth.uid() references perfis (id),
  feito_em timestamptz not null default now(),
  nota text check (nota is null or length(nota) <= 500)
);

-- Histórico de marcar e desmarcar (não editável por ninguém pelo navegador).
create table if not exists campanha_historico (
  id bigserial primary key,
  item_id uuid not null,
  acao text not null check (acao in ('feito', 'desfeito')),
  por uuid,
  em timestamptz not null default now()
);

create or replace function registrar_feito() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.feito_por := auth.uid(); new.feito_em := now();
    insert into campanha_historico (item_id, acao, por) values (new.item_id, 'feito', auth.uid());
    return new;
  end if;
  insert into campanha_historico (item_id, acao, por) values (old.item_id, 'desfeito', auth.uid());
  return old;
end $$;
drop trigger if exists feito_carimbo on campanha_feitos;
create trigger feito_carimbo before insert or delete on campanha_feitos for each row execute function registrar_feito();

-- Importa (ou reimporta) a campanha a partir do JSON gerado por scripts/importar-campanha.mjs.
-- Reimportar atualiza textos e links sem apagar o que já foi marcado como feito.
create or replace function importar_campanha(dados jsonb) returns uuid
language plpgsql security invoker set search_path = public as $$
declare cid uuid; it jsonb;
begin
  -- Pelo site: só equipe. Pelo SQL Editor do Supabase (sem usuário logado): permitido à administração do banco.
  if auth.uid() is not null and not eh_equipe() then raise exception 'Só a equipe importa campanhas.'; end if;
  if jsonb_array_length(coalesce(dados -> 'itens', '[]')) = 0 then raise exception 'Campanha sem dias: nada importado.'; end if;
  insert into campanhas (slug, titulo, casa_ref, fonte_url, importada_por)
  values (dados ->> 'slug', coalesce(dados ->> 'titulo', 'Campanha'), dados ->> 'casa', dados ->> 'fonte_url', auth.uid())
  on conflict (slug) do update set titulo = excluded.titulo, casa_ref = excluded.casa_ref, fonte_url = excluded.fonte_url,
    importada_em = now(), importada_por = auth.uid()
  returning id into cid;
  update campanha_itens set ativo = false where campanha_id = cid
    and chave not in (select x ->> 'chave' from jsonb_array_elements(dados -> 'itens') x);
  for it in select * from jsonb_array_elements(dados -> 'itens') loop
    insert into campanha_itens (campanha_id, chave, dia, rotulo, acoes, ativo)
    values (cid, it ->> 'chave', (it ->> 'dia')::date, it ->> 'rotulo', coalesce(it -> 'acoes', '[]'), true)
    on conflict (campanha_id, chave) do update set dia = excluded.dia, rotulo = excluded.rotulo, acoes = excluded.acoes, ativo = true;
  end loop;
  return cid;
end $$;

alter table campanhas enable row level security;
alter table campanha_itens enable row level security;
alter table campanha_feitos enable row level security;
alter table campanha_historico enable row level security;

drop policy if exists camp_ler on campanhas;
create policy camp_ler on campanhas for select using (posso_casa(casa_ref));
drop policy if exists camp_equipe on campanhas;
create policy camp_equipe on campanhas for all using (eh_equipe()) with check (eh_equipe());
drop policy if exists citem_ler on campanha_itens;
create policy citem_ler on campanha_itens for select using (exists (select 1 from campanhas c where c.id = campanha_id));
drop policy if exists citem_equipe on campanha_itens;
create policy citem_equipe on campanha_itens for all using (eh_equipe()) with check (eh_equipe());

drop policy if exists feito_ler on campanha_feitos;
create policy feito_ler on campanha_feitos for select using (exists (select 1 from campanha_itens i where i.id = item_id));
drop policy if exists feito_marcar on campanha_feitos;
create policy feito_marcar on campanha_feitos for insert with check (
  exists (select 1 from campanha_itens i join campanhas c on c.id = i.campanha_id where i.id = item_id and i.ativo and posso_casa(c.casa_ref)));
drop policy if exists feito_desmarcar on campanha_feitos;
create policy feito_desmarcar on campanha_feitos for delete using (
  exists (select 1 from campanha_itens i join campanhas c on c.id = i.campanha_id where i.id = item_id and posso_casa(c.casa_ref)));
drop policy if exists hist_ler on campanha_historico;
create policy hist_ler on campanha_historico for select using (eh_equipe());

-- Andamento por campanha, para a matriz e para a casa (respeita as políticas).
-- v37 (24/11/2026, achado do simulador): também devolve os dias atrasados (atrasados_dias), para o "Campanha no ritmo"
-- de cada data contar só os dias daquela data, não os da campanha inteira da casa. Mudar o retorno exige recriar a função.
drop function if exists andamento_campanhas();
create function andamento_campanhas()
returns table (campanha_id uuid, slug text, titulo text, casa_ref text, dias int, feitos int, atrasados int, proximo date, atrasados_dias date[])
language sql stable security invoker set search_path = public as $$
  select c.id, c.slug, c.titulo, c.casa_ref,
    count(i.id)::int,
    count(f.item_id)::int,
    count(i.id) filter (where f.item_id is null and i.dia < (now() at time zone 'America/Sao_Paulo')::date)::int,
    min(i.dia) filter (where f.item_id is null and i.dia >= (now() at time zone 'America/Sao_Paulo')::date),
    coalesce(array_agg(i.dia order by i.dia) filter (where f.item_id is null and i.dia < (now() at time zone 'America/Sao_Paulo')::date), '{}')
  from campanhas c join campanha_itens i on i.campanha_id = c.id and i.ativo
  left join campanha_feitos f on f.item_id = i.id
  group by c.id order by c.casa_ref, c.slug;
$$;

grant select, insert, update, delete on campanhas, campanha_itens to authenticated;
grant select, insert, delete on campanha_feitos to authenticated;
grant select on campanha_historico to authenticated;
revoke all on function importar_campanha(jsonb), andamento_campanhas(), posso_casa(text) from public, anon;
grant execute on function importar_campanha(jsonb), andamento_campanhas(), posso_casa(text) to authenticated;

-- v4.1 — material pode ser de uma casa só (ex.: "Plano de Ação do Rooftap"). Vazio = todas as casas.
alter table materiais add column if not exists casa_ref text;
drop policy if exists mat_ler on materiais;
create policy mat_ler on materiais for select using (
  eh_equipe() or (ativo and meu_tipo() = any (publico) and (casa_ref is null or posso_casa(casa_ref)))
);

-- =====================================================================
-- v7 — Contrato automático: a equipe gera o contrato a partir de um modelo, a artista (ou a casa) completa os
-- dados dela, lê até o fim e assina digitando o nome. Fica registrado o texto exato assinado (com hash SHA-256),
-- quando, o IP e o navegador. Nada vai para o Notion. Idempotente.
-- =====================================================================
create table if not exists modelos_contrato (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (length(nome) between 2 and 120),
  texto text not null check (length(texto) between 50 and 60000),
  ativo boolean not null default true,
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now()
);
alter table modelos_contrato enable row level security;
drop policy if exists modcontr_equipe on modelos_contrato;
create policy modcontr_equipe on modelos_contrato for all using (eh_equipe()) with check (eh_equipe());
revoke all on modelos_contrato from anon, authenticated;
grant select, insert, update on modelos_contrato to authenticated;

create table if not exists contratos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references perfis (id) on delete cascade,
  evento_id text,
  titulo text not null check (length(titulo) between 2 and 160),
  modelo_id uuid references modelos_contrato (id) on delete set null,
  -- Minuta com os dados da equipe já preenchidos; os campos da pessoa ficam como {{chave}}.
  texto text not null check (length(texto) between 50 and 80000),
  campos jsonb not null default '[]' check (jsonb_typeof(campos) = 'array'),   -- [{"chave","rotulo"}] que a pessoa preenche
  dados jsonb not null default '{}' check (jsonb_typeof(dados) = 'object'),
  status text not null default 'enviado' check (status in ('enviado', 'assinado', 'cancelado')),
  lido_fim_em timestamptz,
  texto_final text,
  hash text,
  assinado_nome text,
  assinado_em timestamptz,
  ip text,
  navegador text,
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now()
);
create index if not exists contratos_user on contratos (user_id, evento_id);
alter table contratos enable row level security;
drop policy if exists contratos_ler on contratos;
create policy contratos_ler on contratos for select using (user_id = auth.uid() or eh_equipe());
drop policy if exists contratos_criar on contratos;
create policy contratos_criar on contratos for insert with check (eh_equipe() and criado_por = auth.uid() and status = 'enviado'
  and assinado_em is null and texto_final is null and lido_fim_em is null and dados = '{}'::jsonb);
-- A equipe só cancela; o resto muda pelas funções abaixo.
drop policy if exists contratos_cancelar on contratos;
create policy contratos_cancelar on contratos for update using (eh_equipe() and status = 'enviado') with check (eh_equipe() and status = 'cancelado');
revoke all on contratos from anon, authenticated;
grant select, insert on contratos to authenticated;
grant update (status) on contratos to authenticated;

-- Texto com os campos da pessoa substituídos (mesma regra do site, src/contrato.js).
create or replace function contrato_texto(t text, campos jsonb, dados jsonb) returns text language plpgsql immutable as $$
declare c jsonb;
begin
  for c in select * from jsonb_array_elements(campos) loop
    t := replace(t, '{{' || (c->>'chave') || '}}', coalesce(dados->>(c->>'chave'), ''));
  end loop;
  return t;
end $$;

-- Depois de assinado, ninguém altera nada (nem a equipe, nem as funções).
create or replace function contrato_travado() returns trigger language plpgsql as $$
begin
  if old.status = 'assinado' then raise exception 'Contrato assinado não pode ser alterado.'; end if;
  if old.status = 'cancelado' then raise exception 'Contrato cancelado não pode ser alterado.'; end if;
  if new.user_id <> old.user_id or new.texto <> old.texto or new.campos <> old.campos or new.criado_por is distinct from old.criado_por then
    raise exception 'O texto e a pessoa do contrato não mudam depois de enviado. Cancele e gere outro.';
  end if;
  return new;
end $$;
drop trigger if exists trg_contrato_travado on contratos;
create trigger trg_contrato_travado before update on contratos for each row execute function contrato_travado();
drop trigger if exists trg_contrato_apagar on contratos;
create trigger trg_contrato_apagar before delete on contratos for each row when (old.status = 'assinado') execute function contrato_travado();

create or replace function contrato_salvar_dados(cid uuid, d jsonb) returns void language plpgsql security definer set search_path = public as $$
declare k record; c contratos;
begin
  select * into c from contratos where id = cid and user_id = auth.uid() and status = 'enviado';
  if not found then raise exception 'Contrato não encontrado ou já assinado.'; end if;
  if jsonb_typeof(d) <> 'object' then raise exception 'Dados inválidos.'; end if;
  for k in select * from jsonb_each(d) loop
    if not exists (select 1 from jsonb_array_elements(c.campos) x where x->>'chave' = k.key) then raise exception 'Campo % não existe neste contrato.', k.key; end if;
    if jsonb_typeof(k.value) <> 'string' or length(k.value #>> '{}') > 300 or (k.value #>> '{}') ~ '[{}]{2}' then raise exception 'Valor inválido em %.', k.key; end if;
  end loop;
  update contratos set dados = d, lido_fim_em = null where id = cid;   -- mudou o texto: precisa ler de novo até o fim
end $$;

create or replace function contrato_li_ate_o_fim(cid uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  update contratos set lido_fim_em = coalesce(lido_fim_em, now()) where id = cid and user_id = auth.uid() and status = 'enviado';
end $$;

-- h = SHA-256 do texto que a pessoa viu na tela: só assina se for o mesmo texto que o banco monta.
create or replace function assinar_contrato(cid uuid, nome text, h text) returns contratos language plpgsql security definer set search_path = public as $$
declare c contratos; t text; hd json; falta text;
begin
  select * into c from contratos where id = cid and user_id = auth.uid() and status = 'enviado' for update;
  if not found then raise exception 'Contrato não encontrado ou já assinado.'; end if;
  select string_agg(x->>'rotulo', ', ') into falta from jsonb_array_elements(c.campos) x where coalesce(btrim(c.dados->>(x->>'chave')), '') = '';
  if falta is not null then raise exception 'Faltam dados — preencha antes de assinar: %.', falta; end if;
  if c.lido_fim_em is null then raise exception 'Leia o contrato até o fim antes de assinar.'; end if;
  nome := btrim(regexp_replace(coalesce(nome, ''), '\s+', ' ', 'g'));
  if length(nome) < 5 or nome !~ '\s' then raise exception 'Digite o seu nome completo para assinar (é a sua assinatura).'; end if;
  t := contrato_texto(c.texto, c.campos, c.dados);
  if encode(sha256(convert_to(t, 'UTF8')), 'hex') <> lower(coalesce(h, '')) then raise exception 'O contrato mudou enquanto você lia. Recarregue a página e leia de novo.'; end if;
  begin hd := current_setting('request.headers', true)::json; exception when others then hd := null; end;
  update contratos set status = 'assinado', texto_final = t, hash = lower(h), assinado_nome = left(nome, 160), assinado_em = now(),
    ip = left(btrim(split_part(coalesce(hd->>'x-forwarded-for', hd->>'x-real-ip', ''), ',', 1)), 64), navegador = left(hd->>'user-agent', 300)
  where id = cid returning * into c;
  return c;
end $$;
revoke all on function contrato_salvar_dados(uuid, jsonb), contrato_li_ate_o_fim(uuid), assinar_contrato(uuid, text, text) from public, anon;
grant execute on function contrato_salvar_dados(uuid, jsonb), contrato_li_ate_o_fim(uuid), assinar_contrato(uuid, text, text) to authenticated;

-- =====================================================================
-- v8: segurança — P09, V13 e X03 (tests/seguranca.test.mjs). Só banco, compatível com o site no ar.
-- P02, P12 e P13 dependem de mudança no site e ficam para a v9.
-- =====================================================================

-- P09: o gatilho não confia mais na configuração tq.sistema, que qualquer sessão consegue mudar.
-- Passa direto só o que o próprio banco faz: as funções do sistema rodam como dona da tabela
-- (security definer); quem usa o site roda como "authenticated" ou "anon" e não consegue trocar isso.
create or replace function proteger_perfil() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if not eh_adm() then
    new.tipo := old.tipo;
    new.email := old.email;
    if old.codigo_acesso is not null or new.codigo_acesso is not distinct from old.codigo_acesso then
      new.codigo_acesso := old.codigo_acesso;
      new.vinculo_nome := old.vinculo_nome;
    end if;
  elsif old.tipo = 'adm' and new.tipo <> 'adm' and (select count(*) from perfis where tipo = 'adm') <= 1 then
    raise exception 'Esta é a última conta de administração: promova outra pessoa antes.';
  end if;
  return new;
end $$;
revoke all on function proteger_perfil() from public, anon, authenticated;

-- V13: convite de equipe ou administração só vale com prova de que a pessoa é dona da caixa de e-mail:
-- a passagem de "não confirmado" para "confirmado" (clique no link). Cadastrar-se com o e-mail convidado
-- não basta, mesmo se o Supabase estiver com a confirmação de e-mail desligada. Quem já tem conta e foi
-- convidada para equipe/adm é promovida pela administração, em Pessoas.
create or replace function aplicar_convite_interno(uid uuid, mail text, caixa_provada boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare c convites; atual perfis; do_adm boolean;
begin
  select * into c from convites where email = lower(mail) and aceito_em is null;
  if not found then return false; end if;
  if c.tipo in ('equipe', 'adm') and not caixa_provada then return false; end if;  -- convite continua pendente
  select * into atual from perfis where id = uid;
  do_adm := exists (select 1 from perfis where id = c.criado_por and tipo = 'adm');
  if not do_adm and (atual.tipo in ('equipe', 'adm') or atual.codigo_acesso is not null
      or (atual.tipo is distinct from c.tipo and (exists (select 1 from inscricoes_artistas where user_id = uid)
                                                  or exists (select 1 from cadastros_casas where user_id = uid)))) then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  update perfis p set
    tipo = c.tipo,
    nome = case when coalesce(p.nome, '') = '' then c.nome else p.nome end,
    whatsapp = coalesce(p.whatsapp, c.whatsapp),
    codigo_acesso = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.codigo_acesso, p.codigo_acesso) end,
    vinculo_nome = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.vinculo_nome, p.vinculo_nome) end
  where p.id = uid;
  update convites set aceito_em = now() where email = c.email;
  return true;
end $$;
revoke all on function aplicar_convite_interno(uuid, text, boolean) from public, anon, authenticated;

-- Caminhos sem prova da caixa (cadastro, reivindicar ao entrar): só convites de artista e casa.
create or replace function aplicar_convite(uid uuid, mail text) returns boolean
language sql security definer set search_path = public as $$
  select aplicar_convite_interno(uid, mail, false);
$$;
revoke all on function aplicar_convite(uuid, text) from public, anon, authenticated;

-- Confirmação do e-mail é a prova da caixa: aqui convites de equipe/adm valem.
create or replace function ao_confirmar_email() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    if exists (select 1 from admins_iniciais where email = lower(new.email)) then
      update perfis set tipo = 'adm' where id = new.id;
    end if;
    perform aplicar_convite_interno(new.id, new.email, true);
  end if;
  return new;
end $$;
revoke all on function ao_confirmar_email() from public, anon, authenticated;

-- X03: links nos dados de artista e casa só podem ser http(s). Bloqueia javascript:, data:, vbscript: e file:
-- em qualquer campo de texto do formulário (inclusive listas), porque viram <a href> nas telas da equipe.
create or replace function sem_link_perigoso() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.dados is not null and exists (
    select 1 from jsonb_path_query(new.dados, 'lax $.** ? (@.type() == "string")') v
    where (v #>> '{}') ~* '^[[:space:]]*(javascript|data|vbscript|file)[[:space:]]*:'
  ) then
    raise exception 'Link inválido: use um endereço que comece com http:// ou https://.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function sem_link_perigoso() from public, anon, authenticated;
drop trigger if exists trg_inscricao_alinks on inscricoes_artistas;
create trigger trg_inscricao_alinks before insert or update on inscricoes_artistas for each row execute function sem_link_perigoso();
drop trigger if exists trg_casa_alinks on cadastros_casas;
create trigger trg_casa_alinks before insert or update on cadastros_casas for each row execute function sem_link_perigoso();

-- V13 (cadastro): a conta que já nasce confirmada e SEM senha veio de link mágico ou convite por e-mail,
-- ou seja, a pessoa clicou num link que chegou na caixa dela: isso prova a caixa. Já quem se cadastra
-- com senha e nasce confirmada (confirmação de e-mail desligada no Supabase) não provou nada:
-- não vira adm pela lista inicial nem herda convite de equipe/adm; isso só vale ao confirmar o e-mail.
create or replace function novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pedido text := coalesce(new.raw_user_meta_data ->> 'tipo', 'artista');
  caixa_provada boolean := new.email_confirmed_at is not null and coalesce(new.encrypted_password, '') = '';
begin
  insert into perfis (id, email, nome, tipo, senha_definida)
  values (
    new.id, lower(new.email), coalesce(new.raw_user_meta_data ->> 'nome', ''),
    case
      when caixa_provada and exists (select 1 from admins_iniciais where email = lower(new.email)) then 'adm'::tipo_perfil
      when pedido = 'casa' then 'casa'::tipo_perfil
      else 'artista'::tipo_perfil
    end,
    coalesce(new.encrypted_password, '') <> ''
  ) on conflict (id) do nothing;
  if new.email_confirmed_at is not null then perform aplicar_convite_interno(new.id, new.email, caixa_provada); end if;
  return new;
end $$;
revoke all on function novo_usuario() from public, anon, authenticated;

-- =====================================================================
-- v9: segurança — P02, P12 e P13 (tests/seguranca.test.mjs). Banco e site mudam juntos:
-- publique o site novo (que lê perfis por colunas e funciona com o banco antes e depois) ANTES de aplicar.
-- =====================================================================

-- P02: quem não é adm não grava vínculo direto. Colar um código vira um pedido (vinculo_pedido), que a
-- administração confirma em Pessoas; enquanto isso, as métricas do código já abrem no navegador da pessoa.
alter table perfis add column if not exists vinculo_pedido text;
alter table perfis add column if not exists vinculo_pedido_nome text;
alter table perfis add column if not exists vinculo_pedido_em timestamptz;

create or replace function proteger_perfil() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;   -- funções do próprio banco (v8, P09)
  if not eh_adm() then
    new.tipo := old.tipo;
    new.email := old.email;
    new.codigo_acesso := old.codigo_acesso;
    new.vinculo_nome := old.vinculo_nome;
    if old.codigo_acesso is not null then
      new.vinculo_pedido := old.vinculo_pedido; new.vinculo_pedido_nome := old.vinculo_pedido_nome; new.vinculo_pedido_em := old.vinculo_pedido_em;
    elsif new.vinculo_pedido is distinct from old.vinculo_pedido then
      if new.vinculo_pedido is not null and new.vinculo_pedido !~ '^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$' then raise exception 'Código de acesso inválido.'; end if;
      new.vinculo_pedido_nome := left(new.vinculo_pedido_nome, 120);
      new.vinculo_pedido_em := case when new.vinculo_pedido is null then null else now() end;
    else
      new.vinculo_pedido_nome := old.vinculo_pedido_nome; new.vinculo_pedido_em := old.vinculo_pedido_em;
    end if;
  elsif old.tipo = 'adm' and new.tipo <> 'adm' and (select count(*) from perfis where tipo = 'adm') <= 1 then
    raise exception 'Esta é a última conta de administração: promova outra pessoa antes.';
  end if;
  return new;
end $$;
revoke all on function proteger_perfil() from public, anon, authenticated;

-- P12/P13: os códigos de acesso não saem pela API. Cada conta lê o próprio por meu_acesso();
-- só a administração lê os de todos, por codigos_acesso().
revoke select on perfis from authenticated;
grant select (id, email, nome, tipo, whatsapp, vinculo_nome, criado_em, tutorial_visto_em, senha_definida, vinculo_pedido_nome, vinculo_pedido_em) on perfis to authenticated;
create or replace function meu_acesso() returns table (codigo_acesso text, vinculo_pedido text)
language sql stable security definer set search_path = public as $$
  select p.codigo_acesso, p.vinculo_pedido from perfis p where p.id = auth.uid()
$$;
create or replace function codigos_acesso() returns table (id uuid, codigo_acesso text, vinculo_pedido text)
language sql stable security definer set search_path = public as $$
  select p.id, p.codigo_acesso, p.vinculo_pedido from perfis p where eh_adm()
$$;
revoke all on function meu_acesso(), codigos_acesso() from public, anon;
grant execute on function meu_acesso(), codigos_acesso() to authenticated;

-- =====================================================================
-- v10: regras da noite e prazos da Operação (manuais de 21/10/2026). Mesmas regras de src/regras.js.
-- · Formação: alerta acima de trio (o padrão é voz e um instrumento, duo ou trio).
-- · Público sentado é regra fixa: a capacidade sentada passa a bloquear a habilitação de casa nova.
--   Casa já habilitada não perde a habilitação por essa exigência nova (vê um aviso no site até preencher).
-- =====================================================================
create or replace function pre_curadoria(d jsonb, cidades_rede text[] default array[
  'São Paulo','Belo Horizonte','Rio de Janeiro','Brasília','Curitiba','Florianópolis','Porto Alegre',
  'Campinas','Santos','Santo André','Sorocaba','Itajaí','Salvador','Recife']) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  ouvintes int := int_seguro(d ->> 'ouvintes_mensais');
  seguidores int := int_seguro(d ->> 'seguidores_instagram');
  links int := (case when coalesce(d ->> 'spotify', '') <> '' then 1 else 0 end)
             + (case when coalesce(d ->> 'youtube', '') <> '' then 1 else 0 end)
             + (case when coalesce(d ->> 'outro_link', '') <> '' then 1 else 0 end);
  integrantes int := case when coalesce(d ->> 'integrantes', '') = '' then 1 else int_seguro(d ->> 'integrantes') end;
  cache int := int_seguro(d ->> 'cache_minimo');
  cidades jsonb := case when jsonb_typeof(d -> 'cidades_interesse') = 'array' then d -> 'cidades_interesse' else '[]'::jsonb end;
  cidades_ok int := 0;
  completude int := 0; tracao int := 0; tecnica int := 0; circulacao int := 0; condicoes int := 0;
  total int; faixa text; alertas jsonb := '[]'::jsonb;
begin
  if length(coalesce(d ->> 'release', '')) >= 200 then completude := completude + 5; end if;
  if coalesce(d ->> 'foto', '') <> '' then completude := completude + 5; end if;
  if links >= 2 then completude := completude + 5; end if;
  if coalesce(d ->> 'contato_producao', '') <> '' then completude := completude + 5; end if;
  tracao := case when ouvintes >= 50000 then 20 when ouvintes >= 10000 then 15 when ouvintes >= 2000 then 10 when ouvintes >= 500 then 5 else 0 end
          + case when seguidores >= 20000 then 15 when seguidores >= 5000 then 10 when seguidores >= 1000 then 5 else 0 end;
  tecnica := case d ->> 'rider_tipo' when 'circulavel' then 20 when 'condicionado' then 10 when 'especial' then 3 else 0 end;
  select count(*) into cidades_ok from jsonb_array_elements(cidades) c
  where jsonb_typeof(c) = 'string' and c #>> '{}' = any (cidades_rede);
  circulacao := least(15, cidades_ok * 5);
  condicoes := case when (d ->> 'aceita_bonus') = 'true' then 10 when cache > 0 and cache <= 800 then 5 else 0 end;
  total := completude + tracao + tecnica + circulacao + condicoes;
  faixa := case when total >= 65 then 'Prioridade' when total >= 40 then 'Avaliar' else 'Abaixo do corte' end;
  if links = 0 then alertas := alertas || '["Sem link de áudio ou vídeo"]'::jsonb; end if;
  if integrantes > 3 then alertas := alertas || '["Formação acima de trio: o padrão é voz e um instrumento, duo ou trio"]'::jsonb; end if;
  if d ->> 'rider_tipo' = 'especial' then alertas := alertas || '["Rider de produção especial"]'::jsonb; end if;
  if cache > 1500 then alertas := alertas || '["Cachê mínimo acima de R$ 1.500"]'::jsonb; end if;
  if cidades_ok = 0 then alertas := alertas || '["Nenhuma cidade de interesse na rede atual"]'::jsonb; end if;
  return jsonb_build_object(
    'score', total, 'faixa', faixa, 'alertas', alertas,
    'detalhe', jsonb_build_object('completude', completude, 'tracao', tracao, 'tecnica', tecnica, 'circulacao', circulacao, 'condicoes', condicoes)
  );
end $$;

create or replace function pendencias_casa(d jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare hab jsonb := '[]'::jsonb; mat jsonb := '[]'::jsonb; enr jsonb := '[]'::jsonb;
begin
  if coalesce(d ->> 'responsavel', '') = '' then hab := hab || '["Responsável local"]'; end if;
  if coalesce(d ->> 'whatsapp', '') = '' then hab := hab || '["WhatsApp do responsável"]'; end if;
  if coalesce(d ->> 'endereco', '') = '' or coalesce(d ->> 'cidade', '') = '' then hab := hab || '["Endereço e cidade"]'; end if;
  if int_seguro(d ->> 'capacidade') <= 0 then hab := hab || '["Capacidade de público"]'; end if;
  if int_seguro(d ->> 'capacidade_sentado') <= 0 then hab := hab || '["Capacidade de público sentado"]'; end if;
  if coalesce(d ->> 'som', '') in ('', 'nao_tem') then hab := hab || '["Como resolve o som (PA próprio ou parceiro técnico)"]'; end if;
  if (d ->> 'aceite_responsabilidades') is distinct from 'true' then hab := hab || '["Aceite da matriz de responsabilidades da casa"]'; end if;
  if coalesce(d ->> 'palco', '') = '' then mat := mat || '["Medidas do palco"]'; end if;
  if coalesce(d ->> 'microfones', '') = '' then mat := mat || '["Microfones e DIs disponíveis"]'; end if;
  if coalesce(d ->> 'luz', '') = '' then mat := mat || '["Luz (frontal para rosto)"]'; end if;
  if coalesce(d ->> 'restricoes', '') = '' then mat := mat || '["Restrições de horário e volume"]'; end if;
  if coalesce(d ->> 'camarim', '') = '' then mat := mat || '["Camarim"]'; end if;
  if coalesce(d ->> 'backline', '') = '' then enr := enr || '["Backline"]'; end if;
  if coalesce(d ->> 'acessibilidade', '') = '' then enr := enr || '["Acessibilidade"]'; end if;
  if coalesce(d ->> 'instagram', '') = '' then enr := enr || '["Instagram"]'; end if;
  if coalesce(d ->> 'como_chegar', '') = '' then enr := enr || '["Como chegar (transporte e estacionamento)"]'; end if;
  return jsonb_build_object('habilitacao', hab, 'match', mat, 'enriquecimento', enr);
end $$;

create or replace function casa_rehabilitar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Só derruba a habilitação o que já era exigido antes; a capacidade sentada (v10) vira aviso para quem já estava habilitada.
  if new.user_id = auth.uid() and new.status = 'habilitada' and exists (
    select 1 from jsonb_array_elements_text(coalesce(new.pendencias -> 'habilitacao', '[]')) x where x <> 'Capacidade de público sentado'
  ) then
    new.status := 'incompleto';
  end if;
  return new;
end $$;

-- =====================================================================
-- v11: equipe da casa por função e Trilha da Nova Casa (Operações, 27/10/2026). Idempotente.
-- Mesmas regras de src/equipe.js. O site novo funciona com o banco antes e depois (as abas novas avisam).
-- =====================================================================
-- perfis.funcoes vazio = dono da casa (vê tudo da casa); preenchido = pessoa da equipe, que vê só o da função.
alter table perfis add column if not exists funcoes text[];
alter table convites add column if not exists funcoes text[];
grant select (funcoes) on perfis to authenticated;

create or replace function funcoes_erro(fs text[]) returns text
language sql immutable set search_path = public as $$
  select case
    when fs is null or cardinality(fs) = 0 then 'Escolha pelo menos uma função.'
    when exists (select 1 from unnest(fs) f where f not in ('lider', 'produtor', 'anfitriao', 'social_media', 'som', 'bar', 'porta')) then 'Função desconhecida.'
    when 'anfitriao' = any (fs) and 'social_media' = any (fs) then 'Anfitrião e social media nunca são a mesma pessoa.'
    when 'som' = any (fs) and exists (select 1 from unnest(fs) f where f not in ('som', 'lider')) then 'O técnico de som não acumula outra função (só pode ser também o Líder Local).'
    else null end
$$;

-- Casa da conta logada (dono ou equipe) e se ela é o dono (conta da casa ligada, sem função).
create or replace function minha_casa_ref() returns text
language sql stable security definer set search_path = public as $$
  select vinculo_nome from perfis where id = auth.uid() and tipo = 'casa' and vinculo_nome is not null
$$;
create or replace function sou_dono_da_casa(ref text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis where id = auth.uid() and tipo = 'casa' and funcoes is null and codigo_acesso is not null and lower(vinculo_nome) = lower(ref))
$$;
revoke all on function minha_casa_ref(), sou_dono_da_casa(text) from public, anon;
grant execute on function minha_casa_ref(), sou_dono_da_casa(text) to authenticated;

-- A função da pessoa só muda pelo dono (equipe_casa) ou pela administração.
create or replace function proteger_perfil() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;   -- funções do próprio banco (v8, P09)
  if not eh_adm() then
    new.tipo := old.tipo;
    new.email := old.email;
    new.codigo_acesso := old.codigo_acesso;
    new.vinculo_nome := old.vinculo_nome;
    new.funcoes := old.funcoes;
    if old.codigo_acesso is not null then
      new.vinculo_pedido := old.vinculo_pedido; new.vinculo_pedido_nome := old.vinculo_pedido_nome; new.vinculo_pedido_em := old.vinculo_pedido_em;
    elsif new.vinculo_pedido is distinct from old.vinculo_pedido then
      if new.vinculo_pedido is not null and new.vinculo_pedido !~ '^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$' then raise exception 'Código de acesso inválido.'; end if;
      new.vinculo_pedido_nome := left(new.vinculo_pedido_nome, 120);
      new.vinculo_pedido_em := case when new.vinculo_pedido is null then null else now() end;
    else
      new.vinculo_pedido_nome := old.vinculo_pedido_nome; new.vinculo_pedido_em := old.vinculo_pedido_em;
    end if;
  elsif old.tipo = 'adm' and new.tipo <> 'adm' and (select count(*) from perfis where tipo = 'adm') <= 1 then
    raise exception 'Esta é a última conta de administração: promova outra pessoa antes.';
  end if;
  return new;
end $$;
revoke all on function proteger_perfil() from public, anon, authenticated;

-- Convite aceito: a pessoa da equipe da casa recebe a função junto com o vínculo.
create or replace function aplicar_convite_interno(uid uuid, mail text, caixa_provada boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare c convites; atual perfis; do_adm boolean;
begin
  select * into c from convites where email = lower(mail) and aceito_em is null;
  if not found then return false; end if;
  if c.tipo in ('equipe', 'adm') and not caixa_provada then return false; end if;  -- convite continua pendente
  select * into atual from perfis where id = uid;
  do_adm := exists (select 1 from perfis where id = c.criado_por and tipo = 'adm');
  -- Convite de artista ou casa nunca rebaixa conta da equipe ou da administração (nem convite feito pela própria adm).
  if atual.tipo in ('equipe', 'adm') and c.tipo not in ('equipe', 'adm') then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  if not do_adm and (atual.tipo in ('equipe', 'adm') or atual.codigo_acesso is not null
      or (atual.tipo is distinct from c.tipo and (exists (select 1 from inscricoes_artistas where user_id = uid)
                                                  or exists (select 1 from cadastros_casas where user_id = uid)))) then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  update perfis p set
    tipo = c.tipo,
    nome = case when coalesce(p.nome, '') = '' then c.nome else p.nome end,
    whatsapp = coalesce(p.whatsapp, c.whatsapp),
    codigo_acesso = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.codigo_acesso, p.codigo_acesso) end,
    vinculo_nome = case when c.tipo in ('equipe', 'adm') then null else coalesce(c.vinculo_nome, p.vinculo_nome) end,
    funcoes = case when c.tipo = 'casa' then c.funcoes else null end
  where p.id = uid;
  update convites set aceito_em = now() where email = c.email;
  return true;
end $$;
revoke all on function aplicar_convite_interno(uuid, text, boolean) from public, anon, authenticated;

-- Equipe da casa: quem ocupa cada função, com contato e reserva. O dono monta; a equipe da casa e a Central leem.
create table if not exists equipe_casa (
  id uuid primary key default gen_random_uuid(),
  casa_ref text not null,
  nome text not null check (length(nome) between 1 and 120),
  whatsapp text check (whatsapp is null or length(whatsapp) <= 30),
  email text check (email is null or email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'),
  funcoes text[] not null,
  reserva boolean not null default false,
  criado_por uuid references perfis (id) on delete set null default auth.uid(),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create unique index if not exists equipe_casa_email on equipe_casa (lower(casa_ref), email) where email is not null;
alter table equipe_casa enable row level security;
drop policy if exists eqc_ler on equipe_casa;
create policy eqc_ler on equipe_casa for select using (eh_equipe() or lower(casa_ref) = lower(minha_casa_ref()));
drop policy if exists eqc_criar on equipe_casa;
create policy eqc_criar on equipe_casa for insert with check (sou_dono_da_casa(casa_ref));
drop policy if exists eqc_editar on equipe_casa;
create policy eqc_editar on equipe_casa for update using (sou_dono_da_casa(casa_ref)) with check (sou_dono_da_casa(casa_ref));
drop policy if exists eqc_apagar on equipe_casa;
create policy eqc_apagar on equipe_casa for delete using (sou_dono_da_casa(casa_ref));
revoke all on equipe_casa from anon;
grant select, insert, update, delete on equipe_casa to authenticated;

-- Valida as funções (mesmas regras do site) e leva a mudança para a conta da pessoa: mudar a função muda o que
-- ela vê; tirar da equipe (ou trocar o e-mail) desliga a conta da casa e cancela o convite aberto.
create or replace function equipe_casa_sincronizar() returns trigger
language plpgsql security definer set search_path = public as $$
declare e text; antigo text;
begin
  antigo := case when tg_op in ('UPDATE', 'DELETE') then old.email end;
  if tg_op = 'UPDATE' then new.email := nullif(lower(btrim(new.email)), ''); end if;
  if antigo is not null and (tg_op = 'DELETE' or antigo is distinct from new.email) then
    update perfis set codigo_acesso = null, vinculo_nome = null, funcoes = null
      where lower(email) = antigo and tipo = 'casa' and funcoes is not null and lower(vinculo_nome) = lower(old.casa_ref);
    delete from convites where email = antigo and aceito_em is null and funcoes is not null and lower(vinculo_nome) = lower(old.casa_ref);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  new.funcoes := array(select distinct f from unnest(new.funcoes) f order by 1);
  e := funcoes_erro(new.funcoes);
  if e is not null then raise exception '%', e using errcode = '22023'; end if;
  new.nome := btrim(new.nome);
  new.email := nullif(lower(btrim(new.email)), '');
  new.atualizado_em := now();
  if tg_op = 'UPDATE' then new.casa_ref := old.casa_ref; new.criado_por := old.criado_por; new.criado_em := old.criado_em; end if;
  if new.email is not null then
    update perfis set funcoes = new.funcoes where lower(email) = new.email and tipo = 'casa' and funcoes is not null and lower(vinculo_nome) = lower(new.casa_ref);
    update convites set funcoes = new.funcoes where email = new.email and aceito_em is null and funcoes is not null and lower(vinculo_nome) = lower(new.casa_ref);
  end if;
  return new;
end $$;
revoke all on function equipe_casa_sincronizar() from public, anon, authenticated;
drop trigger if exists trg_equipe_casa on equipe_casa;
create trigger trg_equipe_casa before insert or update or delete on equipe_casa for each row execute function equipe_casa_sincronizar();

-- O dono convida uma pessoa da equipe para a plataforma: ela entra ligada à casa, só com a função dela.
create or replace function convidar_equipe_casa(membro uuid) returns text
language plpgsql security definer set search_path = public as $$
declare m equipe_casa; d perfis; ja perfis; cv convites;
begin
  select * into m from equipe_casa where id = membro;
  if not found then raise exception 'Pessoa não encontrada na equipe.'; end if;
  if not sou_dono_da_casa(m.casa_ref) then raise exception 'Só o responsável da casa convida a equipe.'; end if;
  if m.email is null then raise exception 'Coloque o e-mail da pessoa antes de convidar.'; end if;
  select * into d from perfis where id = auth.uid();
  select * into ja from perfis where lower(email) = m.email;
  if found then
    if ja.tipo = 'casa' and ja.funcoes is not null and lower(ja.vinculo_nome) = lower(m.casa_ref) then return 'ja_tem_acesso'; end if;
    raise exception 'Este e-mail já tem uma conta na rede. Peça à equipe do Tranquilo para ligar a conta à sua casa.';
  end if;
  select * into cv from convites where email = m.email;
  if found and (cv.aceito_em is not null or cv.funcoes is null or lower(coalesce(cv.vinculo_nome, '')) <> lower(m.casa_ref)) then
    raise exception 'Este e-mail já tem um convite de outra área da rede. Fale com a equipe do Tranquilo.';
  end if;
  insert into convites (email, tipo, nome, whatsapp, codigo_acesso, vinculo_nome, criado_por, funcoes)
  values (m.email, 'casa', m.nome, m.whatsapp, d.codigo_acesso, d.vinculo_nome, d.id, m.funcoes)
  on conflict (email) do update set nome = excluded.nome, whatsapp = excluded.whatsapp, funcoes = excluded.funcoes, criado_em = now();
  return 'convidado';
end $$;
revoke all on function convidar_equipe_casa(uuid) from public, anon;
grant execute on function convidar_equipe_casa(uuid) to authenticated;

-- A equipe da casa com a situação do acesso de cada pessoa (sem e-mail, convidada, com acesso).
drop function if exists equipe_da_casa();
create or replace function equipe_da_casa() returns table (id uuid, nome text, whatsapp text, email text, funcoes text[], reserva boolean, acesso text)
language sql stable security definer set search_path = public as $$
  select m.id, m.nome, m.whatsapp, m.email, m.funcoes, m.reserva,
    case when m.email is null then 'sem_email'
         when exists (select 1 from perfis p where lower(p.email) = m.email and p.tipo = 'casa' and p.funcoes is not null and lower(p.vinculo_nome) = lower(m.casa_ref)) then 'ativo'
         when exists (select 1 from convites c where c.email = m.email and c.aceito_em is null and c.funcoes is not null) then 'convidado'
         else 'sem_convite' end
  from equipe_casa m where lower(m.casa_ref) = lower(minha_casa_ref())
  order by m.reserva, m.criado_em
$$;
revoke all on function equipe_da_casa() from public, anon;
grant execute on function equipe_da_casa() to authenticated;

-- Passo marcado por qualquer pessoa da casa vale para a casa inteira (o dono vê o que o produtor marcou).
create or replace function checklist_da_casa() returns setof checklist
language sql stable security definer set search_path = public as $$
  select c.* from checklist c join perfis p on p.id = c.user_id
  where p.tipo = 'casa' and minha_casa_ref() is not null and lower(p.vinculo_nome) = lower(minha_casa_ref())
$$;
create or replace function desmarcar_passo_casa(ev text, it text) returns void
language sql security definer set search_path = public as $$
  delete from checklist c using perfis p
  where p.id = c.user_id and p.tipo = 'casa' and minha_casa_ref() is not null and lower(p.vinculo_nome) = lower(minha_casa_ref())
    and c.evento_id = ev and c.item = it
$$;
revoke all on function checklist_da_casa(), desmarcar_passo_casa(text, text) from public, anon;
grant execute on function checklist_da_casa(), desmarcar_passo_casa(text, text) to authenticated;

-- Trilha da Nova Casa: 7 dias úteis, Thales → Gui → Isa → Bruno, com a casa confirmando a parte dela.
-- A nota de passagem (combinado financeiro) é interna: a casa lê a trilha por minha_trilha(), sem a nota.
create table if not exists trilhas (
  casa_ref text primary key check (length(casa_ref) between 1 and 160),
  inicio date not null,
  nota_passagem text check (nota_passagem is null or length(nota_passagem) <= 4000),
  criado_por uuid references perfis (id) on delete set null default auth.uid(),
  criado_em timestamptz not null default now()
);
create table if not exists trilha_marcos (
  casa_ref text not null references trilhas (casa_ref) on delete cascade on update cascade,
  etapa text not null check (etapa ~ '^[a-z_]{2,30}$'),
  feito_por uuid references perfis (id) on delete set null default auth.uid(),
  feito_em timestamptz not null default now(),
  primary key (casa_ref, etapa)
);
alter table trilhas enable row level security;
alter table trilha_marcos enable row level security;
drop policy if exists tri_equipe on trilhas;
create policy tri_equipe on trilhas for all using (eh_equipe()) with check (eh_equipe());
drop policy if exists trm_equipe on trilha_marcos;
create policy trm_equipe on trilha_marcos for all using (eh_equipe()) with check (eh_equipe());
revoke all on trilhas, trilha_marcos from anon;
grant select, insert, update, delete on trilhas, trilha_marcos to authenticated;

create or replace function minha_trilha() returns table (casa_ref text, inicio date, marcos jsonb)
language sql stable security definer set search_path = public as $$
  select t.casa_ref, t.inicio, coalesce((select jsonb_object_agg(m.etapa, m.feito_em) from trilha_marcos m where m.casa_ref = t.casa_ref), '{}'::jsonb)
  from trilhas t where lower(t.casa_ref) = lower(minha_casa_ref())
$$;
-- O dono confirma as etapas que são da casa (as outras, a Central marca).
create or replace function trilha_marcar_casa(etapa_ text, feito boolean) returns void
language plpgsql security definer set search_path = public as $$
declare ref text;
begin
  select t.casa_ref into ref from trilhas t where lower(t.casa_ref) = lower(minha_casa_ref());
  if ref is null then raise exception 'A sua casa ainda não tem trilha.'; end if;
  if not sou_dono_da_casa(ref) then raise exception 'Só o responsável da casa confirma as etapas da trilha.'; end if;
  if etapa_ not in ('resp_espaco', 'leitura', 'data_aprovada', 'equipe_ok', 'homologacao') then raise exception 'Esta etapa é da Central.'; end if;
  if feito then insert into trilha_marcos (casa_ref, etapa) values (ref, etapa_) on conflict do nothing;
  else delete from trilha_marcos where casa_ref = ref and etapa = etapa_; end if;
end $$;
revoke all on function minha_trilha(), trilha_marcar_casa(text, boolean) from public, anon;
grant execute on function minha_trilha(), trilha_marcar_casa(text, boolean) to authenticated;

-- =====================================================================
-- v12: equipe da casa pelo Guia do Franqueado v1.5 (30/10/2026). Idempotente.
-- Cada função é de uma pessoa diferente (só o dono pode ser também o Líder Local, que é o produtor).
-- Depois do treinamento: nomes do tripé em até 1 semana e os pré-requisitos do primeiro evento.
-- Mesmas regras de src/equipe.js.
-- =====================================================================
create or replace function funcoes_erro(fs text[]) returns text
language sql immutable set search_path = public as $$
  select case
    when fs is null or cardinality(fs) = 0 then 'Escolha a função da pessoa.'
    when exists (select 1 from unnest(fs) f where f not in ('lider', 'anfitriao', 'social_media', 'som', 'porta', 'bar')) then 'Função desconhecida.'
    when cardinality(fs) > 1 then 'Cada função é de uma pessoa diferente (Guia do Franqueado). Só o dono pode ser também o Líder Local.'
    else null end
$$;

create or replace function trilha_marcar_casa(etapa_ text, feito boolean) returns void
language plpgsql security definer set search_path = public as $$
declare ref text;
begin
  select t.casa_ref into ref from trilhas t where lower(t.casa_ref) = lower(minha_casa_ref());
  if ref is null then raise exception 'A sua casa ainda não tem treinamento.'; end if;
  if not sou_dono_da_casa(ref) then raise exception 'Só o responsável da casa confirma as etapas do treinamento.'; end if;
  if etapa_ not in ('resp_espaco', 'leitura', 'data_aprovada', 'tripe', 'equipe_ok', 'porta_ingresse', 'planilhas', 'homologacao') then raise exception 'Esta etapa é da Central.'; end if;
  if feito then insert into trilha_marcos (casa_ref, etapa) values (ref, etapa_) on conflict do nothing;
  else delete from trilha_marcos where casa_ref = ref and etapa = etapa_; end if;
end $$;
revoke all on function trilha_marcar_casa(text, boolean) from public, anon;
grant execute on function trilha_marcar_casa(text, boolean) to authenticated;

-- =====================================================================
-- v13: Ficha da Casa fiel à Ficha da unidade (modelo v1 do Gui, 30/10/2026), atualização por solicitação,
-- disponibilidade de datas da casa e combinados da parceria. Idempotente. Mesmas regras de src/regras.js.
-- Fichas antigas usam outros nomes de campo (responsavel, cidade): valem também, nada do que já foi preenchido se perde.
-- =====================================================================
create or replace function pendencias_casa(d jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare hab jsonb := '[]'::jsonb; mat jsonb := '[]'::jsonb; enr jsonb := '[]'::jsonb;
  tem_lista boolean;
begin
  if coalesce(d ->> 'nome', '') = '' then hab := hab || '["Nome da casa"]'; end if;
  if coalesce(nullif(d ->> 'cidade_uf', ''), d ->> 'cidade', '') = '' then hab := hab || '["Cidade/UF"]'; end if;
  if coalesce(d ->> 'endereco', '') = '' then hab := hab || '["Endereço completo"]'; end if;
  if coalesce(nullif(d ->> 'dono_nome', ''), d ->> 'responsavel', '') = '' then hab := hab || '["Dono A: nome completo"]'; end if;
  if coalesce(d ->> 'whatsapp', '') = '' then hab := hab || '["Dono A: WhatsApp"]'; end if;
  if int_seguro(d ->> 'capacidade_sentado') <= 0 then hab := hab || '["Capacidade com público sentado no chão"]'; end if;
  if coalesce(d ->> 'palco', '') = '' then mat := mat || '["Palco (medidas e altura)"]'; end if;
  if coalesce(d ->> 'camarim', '') = '' then mat := mat || '["Camarim"]'; end if;
  if coalesce(d ->> 'som', '') = '' and coalesce(d ->> 'rider', '') = '' then mat := mat || '["Sistema de som ou rider técnico da casa"]'; end if;
  if coalesce(d ->> 'luz', '') = '' then mat := mat || '["Luz"]'; end if;
  if coalesce(d ->> 'menores', '') = '' then mat := mat || '["Menores de idade"]'; end if;
  if coalesce(d ->> 'instagram', '') = '' then enr := enr || '["Instagram da casa"]'; end if;
  if coalesce(d ->> 'como_chegar', '') = '' then enr := enr || '["Como chegar"]'; end if;
  tem_lista := case when jsonb_typeof(d -> 'acessibilidade') = 'array' then jsonb_array_length(d -> 'acessibilidade') > 0 else coalesce(d ->> 'acessibilidade', '') <> '' end;
  if not tem_lista and coalesce(d ->> 'acessibilidade_obs', '') = '' then enr := enr || '["Acessibilidade"]'; end if;
  if not (case when jsonb_typeof(d -> 'dias_semana') = 'array' then jsonb_array_length(d -> 'dias_semana') > 0 else false end) then enr := enr || '["Dias da semana que podem receber o Tranquilo"]'; end if;
  return jsonb_build_object('habilitacao', hab, 'match', mat, 'enriquecimento', enr);
end $$;

create or replace function casa_rehabilitar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Só derruba a habilitação o que já era exigido antes; a capacidade sentada (v10) vira aviso para quem já estava habilitada.
  if new.user_id = auth.uid() and new.status = 'habilitada' and exists (
    select 1 from jsonb_array_elements_text(coalesce(new.pendencias -> 'habilitacao', '[]')) x where x <> 'Capacidade com público sentado no chão'
  ) then
    new.status := 'incompleto';
  end if;
  return new;
end $$;

-- Combinados da parceria (Parte 1 da Ficha: divisão das receitas, contatos, próximos passos). Só a Central grava;
-- a casa lê na própria linha. Ficha já enviada não muda em silêncio: a casa pede a atualização e a Central aprova.
alter table cadastros_casas add column if not exists combinados jsonb;

create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- A equipe não edita os dados da casa; só aplica um pedido aprovado (responder_solicitacao_ficha liga "aplicando").
    if not exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto) then
      new.dados := old.dados;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status in ('em_analise', 'habilitada', 'suspensa') and new.dados is distinct from old.dados then
      raise exception 'A ficha já foi enviada ao Tranquilo: use "Solicitar atualização".' using errcode = '42501';
    end if;
    if old.status in ('habilitada', 'suspensa') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

create table if not exists solicitacoes_ficha (
  id uuid primary key default gen_random_uuid(),
  casa_id uuid not null references cadastros_casas (id) on delete cascade,
  user_id uuid not null references perfis (id) on delete cascade,
  antes jsonb not null default '{}'::jsonb,
  proposto jsonb not null check (jsonb_typeof(proposto) = 'object'),
  mensagem text check (mensagem is null or length(mensagem) <= 1000),
  status text not null default 'pendente' check (status in ('pendente', 'aprovada', 'recusada', 'cancelada')),
  criado_em timestamptz not null default now(),
  revisado_por uuid references perfis (id) on delete set null,
  revisado_em timestamptz,
  resposta text check (resposta is null or length(resposta) <= 1000),
  aplicando boolean not null default false
);
alter table solicitacoes_ficha add column if not exists aplicando boolean not null default false;
alter table solicitacoes_ficha enable row level security;
drop policy if exists sol_ler on solicitacoes_ficha;
create policy sol_ler on solicitacoes_ficha for select using (user_id = auth.uid() or eh_equipe());
revoke all on solicitacoes_ficha from anon, authenticated;
grant select on solicitacoes_ficha to authenticated;

-- A casa pede a atualização: grava só os campos que mudaram, com o valor anterior. Um pedido aberto por casa.
create or replace function solicitar_atualizacao_ficha(proposto jsonb, mensagem text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare c cadastros_casas; mudou jsonb := '{}'::jsonb; antes jsonb := '{}'::jsonb; k text; v jsonb; sid uuid;
begin
  select * into c from cadastros_casas where user_id = auth.uid();
  if not found then raise exception 'Cadastre a casa antes de pedir atualização.'; end if;
  if jsonb_typeof(proposto) <> 'object' then raise exception 'Pedido inválido.'; end if;
  for k, v in select * from jsonb_each(proposto) loop
    if length(k) > 60 or k !~ '^[a-z_0-9]+$' then raise exception 'Campo inválido: %', left(k, 60); end if;
    if exists (select 1 from jsonb_path_query(v, 'lax $.** ? (@.type() == "string")') s
               where (s #>> '{}') ~* '^[[:space:]]*(javascript|data|vbscript|file)[[:space:]]*:') then
      raise exception 'Link inválido: use um endereço que comece com http:// ou https://.' using errcode = '22023';
    end if;
    if (c.dados -> k) is distinct from v and not (coalesce(c.dados ->> k, '') = '' and coalesce(v #>> '{}', '') = '') then
      mudou := mudou || jsonb_build_object(k, v);
      antes := antes || jsonb_build_object(k, coalesce(c.dados -> k, 'null'::jsonb));
    end if;
  end loop;
  if mudou = '{}'::jsonb then raise exception 'Nada mudou em relação à ficha atual.'; end if;
  update solicitacoes_ficha set status = 'cancelada', revisado_em = now(), resposta = 'Substituída por um pedido mais novo.'
    where casa_id = c.id and status = 'pendente';
  insert into solicitacoes_ficha (casa_id, user_id, antes, proposto, mensagem)
  values (c.id, auth.uid(), antes, mudou, left(nullif(btrim(mensagem), ''), 1000)) returning id into sid;
  return sid;
end $$;

create or replace function cancelar_solicitacao_ficha(sid uuid) returns void
language sql security definer set search_path = public as $$
  update solicitacoes_ficha set status = 'cancelada', revisado_em = now()
  where id = sid and user_id = auth.uid() and status = 'pendente'
$$;

-- A Central aprova (a ficha recebe só os campos pedidos) ou recusa, com resposta para a casa.
create or replace function responder_solicitacao_ficha(sid uuid, aprovar boolean, resposta_ text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s solicitacoes_ficha;
begin
  if not eh_equipe() then raise exception 'Só a equipe do Tranquilo responde as solicitações.'; end if;
  select * into s from solicitacoes_ficha where id = sid for update;
  if not found or s.status <> 'pendente' then raise exception 'Esta solicitação não está mais pendente.'; end if;
  if aprovar then
    update solicitacoes_ficha set aplicando = true where id = sid;
    update cadastros_casas set dados = coalesce(dados, '{}'::jsonb) || s.proposto where id = s.casa_id;
  end if;
  update solicitacoes_ficha set status = case when aprovar then 'aprovada' else 'recusada' end,
    revisado_por = auth.uid(), revisado_em = now(), resposta = left(nullif(btrim(resposta_), ''), 1000), aplicando = false
  where id = sid;
end $$;

-- A Central registra os combinados da parceria (Parte 1 da Ficha).
create or replace function definir_combinados(cid uuid, c jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_equipe() then raise exception 'Só a equipe do Tranquilo registra os combinados.'; end if;
  if jsonb_typeof(c) <> 'object' then raise exception 'Combinados inválidos.'; end if;
  update cadastros_casas set combinados = c where id = cid;
end $$;
revoke all on function solicitar_atualizacao_ficha(jsonb, text), cancelar_solicitacao_ficha(uuid), responder_solicitacao_ficha(uuid, boolean, text), definir_combinados(uuid, jsonb) from public, anon;
grant execute on function solicitar_atualizacao_ficha(jsonb, text), cancelar_solicitacao_ficha(uuid), responder_solicitacao_ficha(uuid, boolean, text), definir_combinados(uuid, jsonb) to authenticated;

-- Disponibilidade de datas da casa (área Datas): a casa informa, a Central consulta. Disponível não é reserva.
create table if not exists disponibilidade_casa (
  casa_ref text not null check (length(casa_ref) between 1 and 160),
  dia date not null,
  situacao text not null check (situacao in ('disponivel', 'indisponivel')),
  nota text check (nota is null or length(nota) <= 200),
  atualizado_por uuid references perfis (id) on delete set null default auth.uid(),
  atualizado_em timestamptz not null default now(),
  primary key (casa_ref, dia)
);
alter table disponibilidade_casa enable row level security;
drop policy if exists disp_ler on disponibilidade_casa;
create policy disp_ler on disponibilidade_casa for select using (eh_equipe() or lower(casa_ref) = lower(minha_casa_ref()));
drop policy if exists disp_gravar on disponibilidade_casa;
create policy disp_gravar on disponibilidade_casa for insert with check (sou_dono_da_casa(casa_ref) and dia >= current_date - 1);
drop policy if exists disp_editar on disponibilidade_casa;
create policy disp_editar on disponibilidade_casa for update using (sou_dono_da_casa(casa_ref)) with check (sou_dono_da_casa(casa_ref) and dia >= current_date - 1);
drop policy if exists disp_apagar on disponibilidade_casa;
create policy disp_apagar on disponibilidade_casa for delete using (sou_dono_da_casa(casa_ref));
revoke all on disponibilidade_casa from anon;
grant select, insert, update, delete on disponibilidade_casa to authenticated;
create or replace function disponibilidade_carimbo() returns trigger
language plpgsql set search_path = public as $$
begin new.atualizado_por := auth.uid(); new.atualizado_em := now(); return new; end $$;
drop trigger if exists trg_disp on disponibilidade_casa;
create trigger trg_disp before insert or update on disponibilidade_casa for each row execute function disponibilidade_carimbo();

-- Sua equipe (Ficha v1): Instagram do anfitrião e da social media, observação do técnico de som.
alter table equipe_casa add column if not exists instagram text check (instagram is null or length(instagram) <= 80);
alter table equipe_casa add column if not exists observacao text check (observacao is null or length(observacao) <= 300);
drop function if exists equipe_da_casa();
create or replace function equipe_da_casa() returns table (id uuid, nome text, whatsapp text, email text, instagram text, observacao text, funcoes text[], reserva boolean, acesso text)
language sql stable security definer set search_path = public as $$
  select m.id, m.nome, m.whatsapp, m.email, m.instagram, m.observacao, m.funcoes, m.reserva,
    case when m.email is null then 'sem_email'
         when exists (select 1 from perfis p where lower(p.email) = m.email and p.tipo = 'casa' and p.funcoes is not null and lower(p.vinculo_nome) = lower(m.casa_ref)) then 'ativo'
         when exists (select 1 from convites c where c.email = m.email and c.aceito_em is null and c.funcoes is not null) then 'convidado'
         else 'sem_convite' end
  from equipe_casa m where lower(m.casa_ref) = lower(minha_casa_ref())
  order by m.reserva, m.criado_em
$$;
revoke all on function equipe_da_casa() from public, anon;
grant execute on function equipe_da_casa() to authenticated;

-- =====================================================================
-- v15: encerrar a parceria de uma casa ou a participação de uma artista (regra a validar com o Gui, 11/2026).
-- Nada é apagado: a ficha, as datas e o histórico ficam. A Central muda o status para "encerrada" com uma mensagem;
-- a equipe da casa perde o acesso (o dono continua entrando para ver a mensagem) e a artista perde o vínculo com as datas.
-- As datas futuras são canceladas no Notion (Eventos e Line-up), que continua sendo a fonte da agenda.
-- =====================================================================
alter type status_casa add value if not exists 'encerrada';
alter type status_inscricao add value if not exists 'encerrada';

create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- A equipe não edita os dados da casa; só aplica um pedido aprovado (responder_solicitacao_ficha liga "aplicando").
    if not exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto) then
      new.dados := old.dados;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status::text in ('em_analise', 'habilitada', 'suspensa', 'encerrada') and new.dados is distinct from old.dados then
      raise exception 'A ficha já foi enviada ao Tranquilo: use "Solicitar atualização".' using errcode = '42501';
    end if;
    if old.status::text in ('habilitada', 'suspensa', 'encerrada') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

create or replace function apos_encerrar() returns trigger
language plpgsql security definer set search_path = public as $$
declare ref text;
begin
  if new.status::text <> 'encerrada' or old.status::text = 'encerrada' then return new; end if;
  if tg_table_name = 'cadastros_casas' then
    select vinculo_nome into ref from perfis where id = new.user_id;
    ref := coalesce(nullif(ref, ''), new.dados ->> 'nome');
    if ref is not null then
      update perfis set codigo_acesso = null, vinculo_nome = null, funcoes = null
        where funcoes is not null and lower(vinculo_nome) = lower(ref) and id <> new.user_id;
      update convites set aceito_em = now() where aceito_em is null and lower(vinculo_nome) = lower(ref);
    end if;
  else
    update perfis set codigo_acesso = null, vinculo_nome = null where id = new.user_id;
  end if;
  return new;
end $$;
revoke all on function apos_encerrar() from public, anon, authenticated;
drop trigger if exists trg_encerrar_casa on cadastros_casas;
create trigger trg_encerrar_casa after update of status on cadastros_casas for each row execute function apos_encerrar();
drop trigger if exists trg_encerrar_insc on inscricoes_artistas;
create trigger trg_encerrar_insc after update of status on inscricoes_artistas for each row execute function apos_encerrar();

-- =====================================================================
-- v16: a administração edita a Ficha da casa direto (pedido do Gui, 12/11/2026). A equipe continua só aplicando pedido aprovado.
-- =====================================================================
create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- A equipe não edita os dados da casa; só aplica um pedido aprovado (responder_solicitacao_ficha liga "aplicando").
    -- A administração edita a Ficha direto (importar a Ficha que a casa mandou por outro canal); a equipe só aplica pedido aprovado.
    if not eh_adm() and not exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto) then
      new.dados := old.dados;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status::text in ('em_analise', 'habilitada', 'suspensa', 'encerrada') and new.dados is distinct from old.dados then
      raise exception 'A ficha já foi enviada ao Tranquilo: use "Solicitar atualização".' using errcode = '42501';
    end if;
    if old.status::text in ('habilitada', 'suspensa', 'encerrada') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

-- =====================================================================
-- v17: a administração edita tudo, e toda alteração fica registrada (pedido da Marina, 12/11/2026).
-- auditoria: quem, quando, tabela, registro, operação, antes e depois (só os campos que mudaram).
-- Só a administração lê. Não guarda as tabelas de registro do próprio sistema (diario, diario_servidor, lembretes).
-- =====================================================================
create table if not exists auditoria (
  id bigint generated always as identity primary key,
  quando timestamptz not null default now(),
  quem uuid,
  quem_email text,
  tabela text not null,
  registro text,
  operacao text not null,
  antes jsonb,
  depois jsonb
);
create index if not exists auditoria_quando on auditoria (quando desc);
create index if not exists auditoria_registro on auditoria (tabela, registro);
alter table auditoria enable row level security;
drop policy if exists aud_ler on auditoria;
create policy aud_ler on auditoria for select using (eh_adm());
revoke all on auditoria from anon, authenticated;
grant select on auditoria to authenticated;

create or replace function registrar_auditoria() returns trigger
language plpgsql security definer set search_path = public as $$
declare a jsonb; d jsonb; rid text; uid uuid := auth.uid();
begin
  a := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  d := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, a -> k), jsonb_object_agg(k, d -> k) into a, d
      from jsonb_object_keys(d) k where (a -> k) is distinct from (d -> k) and k not in ('atualizado_em', 'pendencias');
    if a is null then return null; end if;
  end if;
  rid := coalesce(to_jsonb(coalesce(new, old)) ->> 'id', to_jsonb(coalesce(new, old)) ->> 'casa_ref', to_jsonb(coalesce(new, old)) ->> 'email');
  insert into auditoria (quem, quem_email, tabela, registro, operacao, antes, depois)
  values (uid, (select email from perfis where id = uid), tg_table_name, rid, tg_op, a, d);
  return null;
end $$;
revoke all on function registrar_auditoria() from public, anon, authenticated;

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public'
           and tablename not in ('auditoria', 'diario', 'diario_servidor', 'lembretes', 'chaves_internas', 'config_interna') loop
    execute format('drop trigger if exists trg_auditoria on %I', t);
    execute format('create trigger trg_auditoria after insert or update or delete on %I for each row execute function registrar_auditoria()', t);
  end loop;
end $$;

create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    new.user_id := old.user_id; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    if eh_adm() and new.dados is distinct from old.dados then
      -- A administração corrige a inscrição direto; a pré-curadoria é recalculada.
      r := pre_curadoria(new.dados);
      new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    else
      new.dados := old.dados;
      new.score := old.score; new.faixa := old.faixa; new.score_detalhe := old.score_detalhe; new.alertas := old.alertas;
    end if;
    if new.status is distinct from old.status then new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status not in ('rascunho', 'ajustes') then
      raise exception 'Inscrição em análise: aguarde o retorno da curadoria.';
    end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
  else
    new.parecer := null; new.nota_interna := null; new.avaliado_por := null; new.avaliado_em := null;
    new.criado_em := now(); new.enviado_em := null;
  end if;
  if new.status not in ('rascunho', 'em_curadoria') then
    new.status := coalesce(old.status, 'rascunho');
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status = 'em_curadoria' then new.enviado_em := now(); end if;
  return new;
end $$;

-- =====================================================================
-- v18: documentos que abrem dentro do portal (pedido do Gui, 13/11/2026). Idempotente.
-- O conteúdo do documento (HTML) fica na própria versão do material, no banco, e não no repositório:
-- quem lê é quem já lê o material (mesmas regras). Versão continua só de inclusão (nunca reescrita).
-- =====================================================================
alter table material_versoes add column if not exists conteudo_html text;
do $$ begin
  alter table material_versoes add constraint conteudo_html_tamanho check (conteudo_html is null or length(conteudo_html) <= 4000000);
exception when duplicate_object then null; end $$;
alter table material_versoes add column if not exists tem_conteudo boolean generated always as (conteudo_html is not null) stored;

-- =====================================================================
-- v19: só habilita casa com a Ficha mínima completa (pedido da Marina, 17/11/2026). Idempotente.
-- Vale para a equipe e para a administração; casas já habilitadas não mudam (só a passagem para "habilitada").
-- =====================================================================
create or replace function casa_habilitar_completa() returns trigger
language plpgsql security definer set search_path = public as $$
declare falta text;
begin
  if new.status = 'habilitada' and (tg_op = 'INSERT' or old.status is distinct from 'habilitada') then
    select string_agg(x, ', ') into falta from jsonb_array_elements_text(coalesce(pendencias_casa(new.dados) -> 'habilitacao', '[]')) x;
    if falta is not null then
      raise exception 'Não habilitada: falta preencher na Ficha: %.', falta using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_casa_zzhabilitar on cadastros_casas;
create trigger trg_casa_zzhabilitar before insert or update on cadastros_casas for each row execute function casa_habilitar_completa();

-- =====================================================================
-- v20: a conta da casa fica ligada à casa quando a Central habilita a Ficha (teste em produção, 17/11/2026). Idempotente.
-- Antes, a conta só se ligava por um código de acesso do Notion (convite ou Pessoas): casa nova, que ainda não está
-- no Notion, nunca tinha código e via "A conta ainda não está ligada à casa" (sem disponibilidade e sem equipe).
-- · Ao habilitar, a conta dona da Ficha (sem função na equipe) recebe o nome da casa da Ficha, se ainda não tiver vínculo.
-- · O dono da casa é a conta de casa ligada a ela (vinculo_nome só muda pela adm ou pelo banco), com ou sem código do Notion.
-- · Casas já habilitadas sem vínculo ficam ligadas agora.
-- =====================================================================
create or replace function sou_dono_da_casa(ref text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis where id = auth.uid() and tipo = 'casa' and funcoes is null and vinculo_nome is not null and lower(vinculo_nome) = lower(ref))
$$;
revoke all on function sou_dono_da_casa(text) from public, anon;
grant execute on function sou_dono_da_casa(text) to authenticated;

create or replace function casa_ligar_conta() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'habilitada' and (tg_op = 'INSERT' or old.status is distinct from 'habilitada') and nullif(trim(new.dados ->> 'nome'), '') is not null then
    update perfis set vinculo_nome = left(trim(new.dados ->> 'nome'), 160)
      where id = new.user_id and tipo = 'casa' and funcoes is null and vinculo_nome is null;
  end if;
  return null;
end $$;
revoke all on function casa_ligar_conta() from public, anon, authenticated;
drop trigger if exists trg_casa_ligar_conta on cadastros_casas;
create trigger trg_casa_ligar_conta after insert or update of status on cadastros_casas for each row execute function casa_ligar_conta();

update perfis p set vinculo_nome = left(trim(c.dados ->> 'nome'), 160)
  from cadastros_casas c
  where c.user_id = p.id and c.status = 'habilitada' and p.tipo = 'casa' and p.funcoes is null and p.vinculo_nome is null
    and nullif(trim(c.dados ->> 'nome'), '') is not null;

-- =====================================================================
-- v21: datas criadas no portal pela Central (pedido da Marina para a Isa, 17/11/2026). Idempotente.
-- A data nasce no portal com casa, formato, abertura e artistas (contas do portal ou só o nome). A casa e as artistas
-- da data veem na hora; o contrato e a mensagem de cronograma usam a data. O Notion continua só leitura.
-- =====================================================================
create table if not exists datas_portal (
  id uuid primary key default gen_random_uuid(),
  dia date not null,
  abertura time not null default '19:00',
  produto text not null check (produto in ('Apresenta', 'Descubra')),
  casa_id uuid references cadastros_casas (id) on delete set null,
  casa_nome text not null check (length(casa_nome) between 2 and 160),
  cidade text check (cidade is null or length(cidade) <= 120),
  artistas jsonb not null default '[]' check (jsonb_typeof(artistas) = 'array'),   -- [{nome, user_id, ordem, producao}]
  status text not null default 'confirmada' check (status in ('confirmada', 'cancelada')),
  link_ingressos text check (link_ingressos is null or link_ingressos ~ '^https://'),
  observacao text check (observacao is null or length(observacao) <= 2000),
  criado_por uuid default auth.uid() references perfis (id) on delete set null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists datas_portal_dia on datas_portal (dia);
alter table datas_portal enable row level security;
drop policy if exists dp_ler on datas_portal;
create policy dp_ler on datas_portal for select using (
  eh_equipe()
  or exists (select 1 from cadastros_casas c where c.id = casa_id and c.user_id = auth.uid())
  or exists (select 1 from jsonb_array_elements(artistas) a where a ->> 'user_id' = auth.uid()::text)
);
drop policy if exists dp_criar on datas_portal;
create policy dp_criar on datas_portal for insert with check (eh_equipe());
drop policy if exists dp_editar on datas_portal;
create policy dp_editar on datas_portal for update using (eh_equipe()) with check (eh_equipe());
revoke all on datas_portal from anon;
grant select, insert, update on datas_portal to authenticated;
create or replace function datas_portal_carimbo() returns trigger
language plpgsql set search_path = public as $$
begin new.atualizado_em := now(); if tg_op = 'UPDATE' then new.criado_por := old.criado_por; new.criado_em := old.criado_em; end if; return new; end $$;
drop trigger if exists trg_datas_portal on datas_portal;
create trigger trg_datas_portal before insert or update on datas_portal for each row execute function datas_portal_carimbo();
drop trigger if exists trg_auditoria on datas_portal;
create trigger trg_auditoria after insert or update or delete on datas_portal for each row execute function registrar_auditoria();

-- =====================================================================
-- v22: áreas da equipe do Tranquilo (pedido da Marina, 17/11/2026). Idempotente.
-- operacoes (Gui): habilita casas, edita Fichas, publica guias · agenda (Isa): datas, contratos, curadoria de artistas ·
-- marketing (Bruno): campanhas e documentos de marketing. Todos veem curadoria, cadastros e agenda das casas, convidam e
-- sobem treinamentos. Administração vê tudo. Sem área marcada, a conta de equipe continua vendo tudo (como antes).
-- =====================================================================
alter table perfis add column if not exists areas text[];
do $$ begin
  alter table perfis add constraint perfis_areas_validas check (areas is null or areas <@ array['operacoes', 'agenda', 'marketing']::text[]);
exception when duplicate_object then null; end $$;
grant select (areas) on perfis to authenticated;
alter table convites add column if not exists areas text[];
do $$ begin
  alter table convites add constraint convites_areas_validas check (areas is null or areas <@ array['operacoes', 'agenda', 'marketing']::text[]);
exception when duplicate_object then null; end $$;
-- Só a administração define as áreas de alguém da equipe.
create or replace function definir_areas(conta uuid, novas text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_adm() then raise exception 'Só a administração define as áreas da equipe.' using errcode = 'insufficient_privilege'; end if;
  update perfis set areas = nullif(novas, '{}') where id = conta and tipo in ('equipe', 'adm');
end $$;
revoke all on function definir_areas(uuid, text[]) from public, anon;
grant execute on function definir_areas(uuid, text[]) to authenticated;
-- Convite aceito leva as áreas para a conta.
create or replace function convite_areas_na_conta() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.aceito_em is not null and old.aceito_em is null and new.areas is not null then
    update perfis set areas = new.areas where lower(email) = new.email and tipo in ('equipe', 'adm');
  end if;
  return new;
end $$;
drop trigger if exists trg_convite_areas on convites;
create trigger trg_convite_areas after update of aceito_em on convites for each row execute function convite_areas_na_conta();

-- =====================================================================
-- v23: a própria conta não muda as áreas da equipe (só a administração, por definir_areas, ou o convite aceito). 17/11/2026.
-- Idempotente: redefine proteger_perfil com "areas" entre os campos travados.
-- =====================================================================
create or replace function proteger_perfil() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;   -- funções do próprio banco (v8, P09)
  if not eh_adm() then
    new.tipo := old.tipo;
    new.email := old.email;
    new.codigo_acesso := old.codigo_acesso;
    new.vinculo_nome := old.vinculo_nome;
    new.funcoes := old.funcoes;
    new.areas := old.areas;
    if old.codigo_acesso is not null then
      new.vinculo_pedido := old.vinculo_pedido; new.vinculo_pedido_nome := old.vinculo_pedido_nome; new.vinculo_pedido_em := old.vinculo_pedido_em;
    elsif new.vinculo_pedido is distinct from old.vinculo_pedido then
      if new.vinculo_pedido is not null and new.vinculo_pedido !~ '^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$' then raise exception 'Código de acesso inválido.'; end if;
      new.vinculo_pedido_nome := left(new.vinculo_pedido_nome, 120);
      new.vinculo_pedido_em := case when new.vinculo_pedido is null then null else now() end;
    else
      new.vinculo_pedido_nome := old.vinculo_pedido_nome; new.vinculo_pedido_em := old.vinculo_pedido_em;
    end if;
  elsif old.tipo = 'adm' and new.tipo <> 'adm' and (select count(*) from perfis where tipo = 'adm') <= 1 then
    raise exception 'Esta é a última conta de administração: promova outra pessoa antes.';
  end if;
  return new;
end $$;
revoke all on function proteger_perfil() from public, anon, authenticated;

-- =====================================================================
-- v24: disponibilidade do artista, dia a dia (pedido da Marina, 17/11/2026), igual à da casa. Idempotente.
-- O artista marca os dias livres; a equipe cruza com a disponibilidade das casas em "Criar datas" (busca por dia e cidade).
-- =====================================================================
create table if not exists disponibilidade_artista (
  user_id uuid not null default auth.uid() references perfis (id) on delete cascade,
  dia date not null,
  situacao text not null check (situacao in ('disponivel', 'indisponivel')),
  nota text check (nota is null or length(nota) <= 200),
  atualizado_em timestamptz not null default now(),
  primary key (user_id, dia)
);
create index if not exists disp_art_dia on disponibilidade_artista (dia);
alter table disponibilidade_artista enable row level security;
drop policy if exists dispa_ler on disponibilidade_artista;
create policy dispa_ler on disponibilidade_artista for select using (eh_equipe() or user_id = auth.uid());
drop policy if exists dispa_gravar on disponibilidade_artista;
create policy dispa_gravar on disponibilidade_artista for insert with check (user_id = auth.uid() and dia >= current_date - 1 and exists (select 1 from perfis p where p.id = auth.uid() and p.tipo = 'artista'));
drop policy if exists dispa_editar on disponibilidade_artista;
create policy dispa_editar on disponibilidade_artista for update using (user_id = auth.uid()) with check (user_id = auth.uid() and dia >= current_date - 1);
drop policy if exists dispa_apagar on disponibilidade_artista;
create policy dispa_apagar on disponibilidade_artista for delete using (user_id = auth.uid());
revoke all on disponibilidade_artista from anon;
grant select, insert, update, delete on disponibilidade_artista to authenticated;
create or replace function disp_artista_carimbo() returns trigger
language plpgsql set search_path = public as $$
begin new.atualizado_em := now(); if tg_op = 'UPDATE' then new.user_id := old.user_id; end if; return new; end $$;
drop trigger if exists trg_disp_art on disponibilidade_artista;
create trigger trg_disp_art before insert or update on disponibilidade_artista for each row execute function disp_artista_carimbo();
drop trigger if exists trg_auditoria on disponibilidade_artista;
create trigger trg_auditoria after insert or update or delete on disponibilidade_artista for each row execute function registrar_auditoria();

-- =====================================================================
-- v25: a casa e a artista preenchem os campos vazios da própria Ficha mesmo depois de enviada (pedido da Marina,
-- 17/11/2026). O que já estava preenchido continua mudando só por "Solicitar atualização" (casa) ou ajustes da
-- curadoria (artista). Suspensa e encerrada continuam travadas. Idempotente.
-- =====================================================================
create or replace function so_preenche_vazios(antes jsonb, depois jsonb) returns boolean
language sql immutable set search_path = public as $$
  select not exists (
    select 1 from jsonb_each(coalesce(antes, '{}'::jsonb)) a
    where a.value not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb, 'false'::jsonb, '"false"'::jsonb)
      and (coalesce(depois, '{}'::jsonb) -> a.key) is distinct from a.value)
$$;
create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- A equipe não edita os dados da casa; só aplica um pedido aprovado (responder_solicitacao_ficha liga "aplicando").
    -- A administração edita a Ficha direto (importar a Ficha que a casa mandou por outro canal); a equipe só aplica pedido aprovado.
    if not eh_adm() and not exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto) then
      new.dados := old.dados;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status::text in ('em_analise', 'habilitada', 'suspensa', 'encerrada') and new.dados is distinct from old.dados
       and (old.status::text in ('suspensa', 'encerrada') or not so_preenche_vazios(old.dados, new.dados)) then
      raise exception 'O que já foi enviado ao Tranquilo muda por "Solicitar atualização". Campos vazios você preenche direto.' using errcode = '42501';
    end if;
    if old.status::text in ('habilitada', 'suspensa', 'encerrada') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;
create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    new.user_id := old.user_id; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    if eh_adm() and new.dados is distinct from old.dados then
      -- A administração corrige a inscrição direto; a pré-curadoria é recalculada.
      r := pre_curadoria(new.dados);
      new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    else
      new.dados := old.dados;
      new.score := old.score; new.faixa := old.faixa; new.score_detalhe := old.score_detalhe; new.alertas := old.alertas;
    end if;
    if new.status is distinct from old.status then new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status not in ('rascunho', 'ajustes') then
      -- v25: depois de enviada, a artista ainda preenche o que ficou vazio; o resto só muda se a curadoria pedir ajustes.
      if new.dados is distinct from old.dados and old.status::text <> 'encerrada' and so_preenche_vazios(old.dados, new.dados) then
        new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
        new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
        r := pre_curadoria(new.dados);
        new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
        new.atualizado_em := now();
        return new;
      end if;
      raise exception 'Inscrição em análise: aguarde o retorno da curadoria. O que já foi enviado só muda se a curadoria pedir ajustes; campos vazios você preenche direto.';
    end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
  else
    new.parecer := null; new.nota_interna := null; new.avaliado_por := null; new.avaliado_em := null;
    new.criado_em := now(); new.enviado_em := null;
  end if;
  if new.status not in ('rascunho', 'em_curadoria') then
    new.status := coalesce(old.status, 'rascunho');
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status = 'em_curadoria' then new.enviado_em := now(); end if;
  return new;
end $$;

-- =====================================================================
-- v26: a área de Operações (Gui: convites, Ficha do franqueado, contrato com a casa) edita a Ficha da casa direto,
-- como a administração (pedido da Marina, 17/11/2026). Equipe sem área marcada continua sem editar. Idempotente.
-- =====================================================================
create or replace function tem_area(a text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis where id = auth.uid() and (tipo = 'adm' or (tipo = 'equipe' and a = any(coalesce(areas, '{}'::text[])))))
$$;
revoke all on function tem_area(text) from public, anon;
grant execute on function tem_area(text) to authenticated;
create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- A equipe não edita os dados da casa; só aplica um pedido aprovado (responder_solicitacao_ficha liga "aplicando").
    -- A administração e a Operações (v26) editam a Ficha direto; o resto da equipe só aplica pedido aprovado.
    if not (eh_adm() or tem_area('operacoes')) and not exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto) then
      new.dados := old.dados;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status::text in ('em_analise', 'habilitada', 'suspensa', 'encerrada') and new.dados is distinct from old.dados
       and (old.status::text in ('suspensa', 'encerrada') or not so_preenche_vazios(old.dados, new.dados)) then
      raise exception 'O que já foi enviado ao Tranquilo muda por "Solicitar atualização". Campos vazios você preenche direto.' using errcode = '42501';
    end if;
    if old.status::text in ('habilitada', 'suspensa', 'encerrada') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

-- =====================================================================
-- v27: disponibilidade fixa por dia da semana (pedido da Marina e da Isa, 17/11/2026). Idempotente.
-- A casa (dono) e a artista marcam os dias da semana em que sempre podem; esses dias contam como disponíveis
-- no calendário e no cruzamento da Isa. Um dia marcado no calendário (disponível ou indisponível) vale sobre a semana.
-- Uma linha por casa (casa_ref) ou por artista (user_id). dias: 0 = domingo … 6 = sábado.
-- =====================================================================
create table if not exists disponibilidade_semanal (
  id uuid primary key default gen_random_uuid(),
  casa_ref text check (casa_ref is null or length(casa_ref) between 1 and 160),
  user_id uuid references perfis (id) on delete cascade,
  dias smallint[] not null default '{}' check (dias <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  atualizado_por uuid default auth.uid() references perfis (id) on delete set null,
  atualizado_em timestamptz not null default now(),
  check ((casa_ref is null) <> (user_id is null))
);
create unique index if not exists disp_sem_casa on disponibilidade_semanal (lower(casa_ref)) where casa_ref is not null;
-- Índice antigo (um padrão por artista); a v29 troca por um por artista e cidade. Só cria em banco que ainda não tem o novo.
do $$ begin
  if to_regclass('public.disp_sem_user_cid') is null then
    create unique index if not exists disp_sem_user on disponibilidade_semanal (user_id) where user_id is not null;
  end if;
end $$;
alter table disponibilidade_semanal enable row level security;
drop policy if exists dsem_ler on disponibilidade_semanal;
create policy dsem_ler on disponibilidade_semanal for select using (
  eh_equipe() or user_id = auth.uid() or (casa_ref is not null and lower(casa_ref) = lower(minha_casa_ref())));
drop policy if exists dsem_gravar on disponibilidade_semanal;
create policy dsem_gravar on disponibilidade_semanal for insert with check (
  (casa_ref is not null and sou_dono_da_casa(casa_ref))
  or (user_id = auth.uid() and exists (select 1 from perfis p where p.id = auth.uid() and p.tipo = 'artista')));
drop policy if exists dsem_editar on disponibilidade_semanal;
create policy dsem_editar on disponibilidade_semanal for update
  using ((casa_ref is not null and sou_dono_da_casa(casa_ref)) or user_id = auth.uid())
  with check ((casa_ref is not null and sou_dono_da_casa(casa_ref)) or user_id = auth.uid());
revoke all on disponibilidade_semanal from anon;
grant select, insert, update on disponibilidade_semanal to authenticated;
create or replace function disp_semanal_carimbo() returns trigger
language plpgsql set search_path = public as $$
begin
  new.atualizado_em := now(); new.atualizado_por := auth.uid();
  if tg_op = 'UPDATE' then new.casa_ref := old.casa_ref; new.user_id := old.user_id; end if;
  new.dias := array(select distinct x from unnest(new.dias) x order by x);
  return new;
end $$;
drop trigger if exists trg_disp_sem on disponibilidade_semanal;
create trigger trg_disp_sem before insert or update on disponibilidade_semanal for each row execute function disp_semanal_carimbo();
drop trigger if exists trg_auditoria on disponibilidade_semanal;
create trigger trg_auditoria after insert or update or delete on disponibilidade_semanal for each row execute function registrar_auditoria();

-- =====================================================================
-- v28: a equipe confere o contrato assinado que a pessoa enviou (pedido da Marina, 17/11/2026). Idempotente.
-- O Tranquilo manda o contrato já assinado; a artista ou a casa completa os dados, baixa o PDF, assina fora do portal
-- e envia o arquivo (armazenamento "materiais", pasta <conta>/contrato_<id>/). A equipe abre o arquivo e:
--   · "Conferir e confirmar": guarda quem conferiu e quando; o contrato fica "Assinado e conferido" e não muda mais;
--   · "Pedir de novo": guarda o motivo; a pessoa vê o pedido na tela do contrato e envia outro arquivo.
-- Quem confere: contrato de casa → área Operações (Gui); de artista → área Agenda (Isa); administração sempre.
-- Equipe sem área marcada continua vendo e fazendo tudo de contrato (como na tela). A auditoria (v17) já registra a mudança.
-- =====================================================================
alter table contratos add column if not exists conferido_em timestamptz;
alter table contratos add column if not exists conferido_por uuid;
alter table contratos add column if not exists devolvido_em timestamptz;
alter table contratos add column if not exists devolvido_por uuid;
alter table contratos add column if not exists devolvido_motivo text;
do $$ begin
  alter table contratos add constraint contratos_devolvido_motivo check (devolvido_motivo is null or length(devolvido_motivo) <= 500);
exception when duplicate_object then null; end $$;
-- A equipe cria o contrato sem conferência nem pedido de novo (esses campos só mudam por conferir_contrato).
drop policy if exists contratos_criar on contratos;
create policy contratos_criar on contratos for insert with check (eh_equipe() and criado_por = auth.uid() and status = 'enviado'
  and assinado_em is null and texto_final is null and lido_fim_em is null and dados = '{}'::jsonb
  and conferido_em is null and conferido_por is null and devolvido_em is null and devolvido_por is null and devolvido_motivo is null);
-- Depois de conferido, nada muda (como o assinado no portal), nem é apagado.
create or replace function contrato_travado() returns trigger language plpgsql as $$
begin
  if old.status = 'assinado' then raise exception 'Contrato assinado não pode ser alterado.'; end if;
  if old.status = 'cancelado' then raise exception 'Contrato cancelado não pode ser alterado.'; end if;
  if old.conferido_em is not null then raise exception 'Contrato já conferido pela equipe não pode ser alterado.'; end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.user_id <> old.user_id or new.texto <> old.texto or new.campos <> old.campos or new.criado_por is distinct from old.criado_por then
    raise exception 'O texto e a pessoa do contrato não mudam depois de enviado. Cancele e gere outro.';
  end if;
  return new;
end $$;
drop trigger if exists trg_contrato_apagar on contratos;
create trigger trg_contrato_apagar before delete on contratos for each row when (old.status = 'assinado' or old.conferido_em is not null) execute function contrato_travado();
-- Os dados da pessoa não mudam depois de conferido.
create or replace function contrato_salvar_dados(cid uuid, d jsonb) returns void language plpgsql security definer set search_path = public as $$
declare k record; c contratos;
begin
  select * into c from contratos where id = cid and user_id = auth.uid() and status = 'enviado' and conferido_em is null;
  if not found then raise exception 'Contrato não encontrado, já assinado ou já conferido pela equipe.'; end if;
  if jsonb_typeof(d) <> 'object' then raise exception 'Dados inválidos.'; end if;
  for k in select * from jsonb_each(d) loop
    if not exists (select 1 from jsonb_array_elements(c.campos) x where x->>'chave' = k.key) then raise exception 'Campo % não existe neste contrato.', k.key; end if;
    if jsonb_typeof(k.value) <> 'string' or length(k.value #>> '{}') > 300 or (k.value #>> '{}') ~ '[{}]{2}' then raise exception 'Valor inválido em %.', k.key; end if;
  end loop;
  update contratos set dados = d, lido_fim_em = null where id = cid;   -- mudou o texto: precisa ler de novo até o fim
end $$;
-- aceitar = true: confere e confirma. aceitar = false: pede o arquivo de novo, com o motivo (a pessoa vê).
create or replace function conferir_contrato(cid uuid, aceitar boolean, motivo text default null) returns contratos
language plpgsql security definer set search_path = public as $$
declare c contratos; dono text; area text; ultimo timestamptz; prefixo text;
begin
  if not eh_equipe() then raise exception 'Só a equipe do Tranquilo confere contratos.' using errcode = '42501'; end if;
  select * into c from contratos where id = cid for update;
  if not found then raise exception 'Contrato não encontrado.'; end if;
  select tipo into dono from perfis where id = c.user_id;
  area := case when dono = 'casa' then 'operacoes' else 'agenda' end;
  if not exists (select 1 from perfis p where p.id = auth.uid() and (p.tipo = 'adm' or (p.tipo = 'equipe'
      and (coalesce(cardinality(p.areas), 0) = 0 or area = any(p.areas))))) then
    raise exception 'Este contrato é conferido pela área de % (ou pela administração).', case area when 'operacoes' then 'Operações' else 'Agenda' end using errcode = '42501';
  end if;
  if c.status = 'cancelado' then raise exception 'Contrato cancelado: não há o que conferir.'; end if;
  if c.status = 'assinado' then raise exception 'Este contrato foi assinado dentro do portal: não precisa conferir.'; end if;
  if c.conferido_em is not null then raise exception 'Este contrato já foi conferido.'; end if;
  -- Arquivo assinado enviado pela pessoa (com o armazenamento do Supabase; no banco de teste sem ele, a checagem fica de fora).
  if to_regclass('storage.objects') is not null then
    prefixo := c.user_id::text || '/contrato_' || c.id::text || '/';
    execute 'select max(created_at) from storage.objects where bucket_id = ''materiais'' and left(name, length($1)) = $1' into ultimo using prefixo;
    if ultimo is null then raise exception 'O arquivo assinado ainda não chegou: não há o que conferir.'; end if;
    if c.devolvido_em is not null and ultimo <= c.devolvido_em then raise exception 'O arquivo novo ainda não chegou: a pessoa precisa enviar de novo antes.'; end if;
  end if;
  if aceitar then
    update contratos set conferido_em = now(), conferido_por = auth.uid(), devolvido_em = null, devolvido_por = null, devolvido_motivo = null
      where id = cid returning * into c;
  else
    motivo := btrim(regexp_replace(coalesce(motivo, ''), '\s+', ' ', 'g'));
    if length(motivo) < 5 then raise exception 'Escreva o motivo: a pessoa vai ler o que precisa corrigir.'; end if;
    update contratos set devolvido_em = now(), devolvido_por = auth.uid(), devolvido_motivo = left(motivo, 500)
      where id = cid returning * into c;
    -- O passo "contrato" da data volta a ficar pendente até chegar o arquivo novo.
    if c.evento_id is not null then delete from checklist where user_id = c.user_id and evento_id = c.evento_id and item = 'contrato'; end if;
  end if;
  return c;
end $$;
revoke all on function conferir_contrato(uuid, boolean, text) from public, anon;
grant execute on function conferir_contrato(uuid, boolean, text) to authenticated;

-- =====================================================================
-- v29: disponibilidade semanal do artista por cidade (pedido da Marina, 17/11/2026). Idempotente.
-- O artista que circula marca, para cada cidade, os dias da semana em que pode tocar (ex.: São Paulo seg/ter/qua,
-- Campinas ter/qua, BH qui/sex). Linha sem cidade vale para qualquer cidade (como antes).
-- =====================================================================
alter table disponibilidade_semanal add column if not exists cidade text check (cidade is null or length(cidade) between 1 and 120);
drop index if exists disp_sem_user;
create unique index if not exists disp_sem_user_cid on disponibilidade_semanal (user_id, lower(coalesce(cidade, ''))) where user_id is not null;
drop policy if exists dsem_apagar on disponibilidade_semanal;
create policy dsem_apagar on disponibilidade_semanal for delete using (user_id = auth.uid() or (casa_ref is not null and sou_dono_da_casa(casa_ref)));
grant delete on disponibilidade_semanal to authenticated;
create or replace function disp_semanal_carimbo() returns trigger
language plpgsql set search_path = public as $$
begin
  new.atualizado_em := now(); new.atualizado_por := auth.uid();
  if tg_op = 'UPDATE' then new.casa_ref := old.casa_ref; new.user_id := old.user_id; new.cidade := old.cidade; end if;
  if new.casa_ref is not null then new.cidade := null; end if;
  new.dias := array(select distinct x from unnest(new.dias) x order by x);
  return new;
end $$;

-- =====================================================================
-- v30: senha no primeiro acesso (pedido da Marina, 18/11/2026). Idempotente.
-- A conta criada pelo link do e-mail (convite por signInWithOtp) nascia com senha_definida = true: o Supabase (GoTrue)
-- cria o usuário do link mágico com uma senha aleatória interna, então encrypted_password não fica vazio, e o portal
-- achava que a pessoa já tinha senha. O site agora marca a conta convidada com "pelo_link" nos metadados e,
-- nesse caso, senha_definida nasce false (a pessoa cria a senha no primeiro acesso). Resto da função igual à V13.
-- =====================================================================
create or replace function novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pedido text := coalesce(new.raw_user_meta_data ->> 'tipo', 'artista');
  caixa_provada boolean := new.email_confirmed_at is not null and coalesce(new.encrypted_password, '') = '';
  pelo_link boolean := coalesce(new.raw_user_meta_data ->> 'pelo_link', '') = '1';
begin
  insert into perfis (id, email, nome, tipo, senha_definida)
  values (
    new.id, lower(new.email), coalesce(new.raw_user_meta_data ->> 'nome', ''),
    case
      when caixa_provada and exists (select 1 from admins_iniciais where email = lower(new.email)) then 'adm'::tipo_perfil
      when pedido = 'casa' then 'casa'::tipo_perfil
      else 'artista'::tipo_perfil
    end,
    coalesce(new.encrypted_password, '') <> '' and not pelo_link
  ) on conflict (id) do nothing;
  if new.email_confirmed_at is not null then perform aplicar_convite_interno(new.id, new.email, caixa_provada); end if;
  return new;
end $$;
revoke all on function novo_usuario() from public, anon, authenticated;

-- =====================================================================
-- v31: line-up da data com vários artistas e um contrato para cada um (pedido da Marina, 18/11/2026). Idempotente.
-- O line-up (datas_portal.artistas) é editável: a equipe adiciona ou remove artistas (o Descubra tem 3 por padrão).
-- Regras no banco, iguais às do site (src/regras.js, normalizarLineup):
--   · data confirmada tem pelo menos 1 artista, no máximo 12, cada um com nome; ninguém aparece duas vezes
--     (mesmo nome, sem diferença de maiúsculas e espaços, ou mesma conta);
--   · artista com conta tirado do line-up: o contrato dele desta data que ainda espera assinatura é cancelado
--     (assinado ou já conferido não muda; a equipe resolve por fora). O site pede a confirmação antes de salvar.
-- Contratos continuam um por pessoa (contratos.user_id), com evento_id = 'p:<id da data>'. Nada muda nas tabelas.
-- =====================================================================
create or replace function datas_portal_lineup() returns trigger
language plpgsql set search_path = public as $$
declare a jsonb; nomes text[] := '{}'; contas text[] := '{}'; n text; u text;
begin
  if tg_op = 'UPDATE' and new.artistas is not distinct from old.artistas and new.status is not distinct from old.status then return new; end if;
  if jsonb_array_length(new.artistas) > 12 then raise exception 'O line-up tem no máximo 12 artistas.'; end if;
  if new.status = 'confirmada' and jsonb_array_length(new.artistas) < 1 then raise exception 'A data precisa de pelo menos 1 artista no line-up.'; end if;
  for a in select * from jsonb_array_elements(new.artistas) loop
    if jsonb_typeof(a) <> 'object' then raise exception 'Artista do line-up inválido.'; end if;
    n := lower(btrim(regexp_replace(coalesce(a ->> 'nome', ''), '\s+', ' ', 'g')));
    if n = '' or length(n) > 160 then raise exception 'Cada artista do line-up precisa de um nome (até 160 letras).'; end if;
    if n = any(nomes) then raise exception '% aparece duas vezes no line-up.', a ->> 'nome'; end if;
    nomes := nomes || n;
    u := nullif(a ->> 'user_id', '');
    if u is not null then
      if u = any(contas) then raise exception 'A mesma conta aparece duas vezes no line-up.'; end if;
      contas := contas || u;
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists trg_datas_portal_lineup on datas_portal;
create trigger trg_datas_portal_lineup before insert or update on datas_portal for each row execute function datas_portal_lineup();

create or replace function datas_portal_tirou_artista() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update contratos set status = 'cancelado'
   where evento_id = 'p:' || new.id::text and status = 'enviado' and conferido_em is null
     and user_id::text in (select x ->> 'user_id' from jsonb_array_elements(old.artistas) x where coalesce(x ->> 'user_id', '') <> ''
                           except select y ->> 'user_id' from jsonb_array_elements(new.artistas) y where coalesce(y ->> 'user_id', '') <> '');
  return new;
end $$;
revoke all on function datas_portal_lineup(), datas_portal_tirou_artista() from public, anon, authenticated;
drop trigger if exists trg_datas_portal_tirou on datas_portal;
create trigger trg_datas_portal_tirou after update of artistas on datas_portal for each row
  when (old.artistas is distinct from new.artistas) execute function datas_portal_tirou_artista();

-- =====================================================================
-- v32: a casa vê a mesma campanha que a equipe vê para ela (pedido da Marina, 18/11/2026). Idempotente.
-- Antes, a campanha só aparecia para a conta da casa ligada por convite aceito com o MESMO nome escrito em
-- campanhas.casa_ref. Conta ligada pela Ficha habilitada (v20) ou pelo banco, ou nome escrito diferente
-- ("TESTE · Bar do Farol" x "Bar do Farol", maiúsculas, espaços), via "Nenhuma campanha para a sua casa ainda",
-- enquanto a equipe via os dias atrasados.
-- · chave_casa(): o mesmo nome normalizado do site (TQCampanha.chaveCasa em src/campanha.js): sem acento,
--   minúsculas, espaços simples, sem o prefixo "TESTE · " e sem o sufixo "(teste)".
-- · posso_casa(): equipe, ou a conta de casa ligada à casa (perfis.vinculo_nome, que só muda pela adm, pelo
--   convite ou pela Ficha habilitada: ver P02/P03 em tests/seguranca.test.mjs), ou o convite aceito como antes.
-- ==============================================================
create or replace function chave_casa(nome text) returns text
language sql immutable set search_path = public as $$
  select nullif(btrim(regexp_replace(regexp_replace(regexp_replace(
    translate(lower(coalesce(nome, '')), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
    '^\s*teste\s*[·:\-–—]\s*', ''), '\s*\(\s*teste\s*\)\s*$', ''), '\s+', ' ', 'g')), '')
$$;
grant execute on function chave_casa(text) to authenticated;

create or replace function posso_casa(ref text) returns boolean
language sql stable security definer set search_path = public as $$
  select eh_equipe() or (chave_casa(ref) is not null and (
    exists (select 1 from perfis p where p.id = auth.uid() and p.tipo = 'casa' and p.vinculo_nome is not null
              and chave_casa(p.vinculo_nome) = chave_casa(ref))
    or exists (
      select 1 from perfis p
        join auth.users u on u.id = p.id
        join convites c on c.email = lower(u.email)
      where p.id = auth.uid() and p.tipo = 'casa' and c.tipo = 'casa'
        and c.aceito_em is not null and u.email_confirmed_at is not null
        and c.vinculo_nome is not null and chave_casa(c.vinculo_nome) = chave_casa(ref))));
$$;
revoke all on function posso_casa(text) from public, anon;
grant execute on function posso_casa(text) to authenticated;
-- v33: todos os formatos do Notion em Criar datas (pedido da Marina, 18/11/2026). Idempotente.
-- Além de Descubra e Apresenta, a data pode ser Turnê (o mesmo artista em várias cidades; cada data segue o Apresenta)
-- e Noite Tranquilo (segue o Descubra; regra a validar). As regras de cada formato ficam em src/regras.js (FORMATOS).
-- =====================================================================
alter table datas_portal drop constraint if exists datas_portal_produto_check;
alter table datas_portal add constraint datas_portal_produto_check check (produto in ('Apresenta', 'Descubra', 'Turnê', 'Noite Tranquilo'));

-- =====================================================================
-- v34: propostas de atualização a partir do histórico (pedido da Marina, 18/11/2026). Idempotente; vale para teste e produção.
-- A equipe (Isa → artistas, área Agenda; Gui → casas, área Operações; administração e equipe sem área → todos) propõe
-- campos da Ficha e a disponibilidade semanal por cidade, já preenchidos pelo histórico do Notion. A pessoa aceita tudo,
-- ajusta ou recusa em "Próximos passos". Aceita, a Ficha e a disponibilidade mudam na hora, mesmo com a Ficha já enviada:
-- a proposta aceita é a exceção autorizada às travas de ficha enviada (v25/v26). Quem ainda não tem conta recebe convite;
-- ao aceitar o convite, a proposta passa a ser dela (convite_email). Tudo fica no histórico de alterações (auditoria).
-- =====================================================================
create table if not exists propostas_atualizacao (
  id uuid primary key default gen_random_uuid(),
  alvo_tipo text not null check (alvo_tipo in ('artista', 'casa')),
  alvo_user uuid references perfis (id) on delete cascade,
  alvo_ref text check (alvo_ref is null or length(alvo_ref) between 1 and 160),
  convite_email text check (convite_email is null or (convite_email = lower(convite_email) and length(convite_email) <= 200)),
  campos jsonb not null default '{}'::jsonb check (jsonb_typeof(campos) = 'object'),
  disponibilidade jsonb check (disponibilidade is null or jsonb_typeof(disponibilidade) = 'array'),
  antes jsonb not null default '{}'::jsonb,
  aplicado jsonb,
  motivo text check (motivo is null or length(motivo) <= 1000),
  status text not null default 'pendente' check (status in ('pendente', 'aceita', 'recusada', 'ajustada')),
  criado_por uuid default auth.uid() references perfis (id) on delete set null,
  criado_em timestamptz not null default now(),
  respondido_em timestamptz,
  aplicando boolean not null default false,
  check (alvo_user is not null or alvo_ref is not null),
  check (campos <> '{}'::jsonb or coalesce(jsonb_array_length(disponibilidade), 0) > 0)
);
create index if not exists propostas_alvo on propostas_atualizacao (alvo_user, status);
create index if not exists propostas_convite on propostas_atualizacao (convite_email) where convite_email is not null;

-- Quem da equipe propõe para quem: artista → Agenda; casa → Operações; administração e equipe sem área → todos.
create or replace function pode_propor(alvo text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis where id = auth.uid() and (tipo = 'adm' or (tipo = 'equipe'
    and (coalesce(cardinality(areas), 0) = 0 or (case when alvo = 'casa' then 'operacoes' else 'agenda' end) = any(areas)))))
$$;
revoke all on function pode_propor(text) from public, anon;
grant execute on function pode_propor(text) to authenticated;

alter table propostas_atualizacao enable row level security;
drop policy if exists prop_ler on propostas_atualizacao;
create policy prop_ler on propostas_atualizacao for select using (pode_propor(alvo_tipo) or alvo_user = auth.uid());
drop policy if exists prop_criar on propostas_atualizacao;
create policy prop_criar on propostas_atualizacao for insert with check (pode_propor(alvo_tipo));
revoke all on propostas_atualizacao from anon, authenticated;
grant select, insert on propostas_atualizacao to authenticated;

-- Valida a disponibilidade proposta: [{ "cidade": "Campinas", "dias": [5, 6] }, …]; dias de 0 (domingo) a 6 (sábado).
create or replace function proposta_disp_valida(d jsonb) returns boolean
language sql immutable set search_path = public as $$
  select d is null or (jsonb_typeof(d) = 'array' and jsonb_array_length(d) <= 30 and not exists (
    select 1 from jsonb_array_elements(d) it
    where jsonb_typeof(it) <> 'object' or jsonb_typeof(it -> 'dias') is distinct from 'array'
      or jsonb_array_length(it -> 'dias') = 0
      or exists (select 1 from jsonb_array_elements(it -> 'dias') x where jsonb_typeof(x) <> 'number' or (x #>> '{}') not in ('0', '1', '2', '3', '4', '5', '6'))
      or length(coalesce(it ->> 'cidade', '')) > 120))
$$;
create or replace function proposta_campos_validos(c jsonb) returns void
language plpgsql set search_path = public as $$
declare k text; v jsonb;
begin
  if jsonb_typeof(c) <> 'object' then raise exception 'Proposta inválida.' using errcode = '22023'; end if;
  for k, v in select * from jsonb_each(c) loop
    if length(k) > 60 or k !~ '^[a-z_0-9]+$' then raise exception 'Campo inválido: %', left(k, 60) using errcode = '22023'; end if;
    if length(v::text) > 4000 then raise exception 'Valor grande demais em %.', k using errcode = '22023'; end if;
    if exists (select 1 from jsonb_path_query(v, 'lax $.** ? (@.type() == "string")') s
               where (s #>> '{}') ~* '^[[:space:]]*(javascript|data|vbscript|file)[[:space:]]*:') then
      raise exception 'Link inválido: use um endereço que comece com http:// ou https://.' using errcode = '22023';
    end if;
  end loop;
end $$;

create or replace function proposta_carimbo() returns trigger
language plpgsql security definer set search_path = public as $$
declare pf perfis; d jsonb;
begin
  new.criado_por := auth.uid(); new.criado_em := now(); new.status := 'pendente'; new.respondido_em := null;
  new.aplicado := null; new.aplicando := false;
  new.motivo := left(nullif(btrim(new.motivo), ''), 1000); new.alvo_ref := left(nullif(btrim(new.alvo_ref), ''), 160);
  new.convite_email := nullif(lower(btrim(new.convite_email)), '');
  perform proposta_campos_validos(new.campos);
  if not proposta_disp_valida(new.disponibilidade) then raise exception 'Disponibilidade inválida: escolha os dias da semana (domingo a sábado).' using errcode = '22023'; end if;
  if new.alvo_user is null and new.convite_email is not null then
    select p.id into new.alvo_user from perfis p where lower(p.email) = new.convite_email limit 1;
  end if;
  if new.alvo_user is not null then
    select * into pf from perfis where id = new.alvo_user;
    if not found or pf.tipo::text <> new.alvo_tipo or (new.alvo_tipo = 'casa' and pf.funcoes is not null) then
      raise exception 'A conta escolhida não é % (ou é da equipe da casa, não o responsável).', new.alvo_tipo using errcode = '22023';
    end if;
    d := case when new.alvo_tipo = 'artista' then (select dados from inscricoes_artistas where user_id = new.alvo_user)
              else (select dados from cadastros_casas where user_id = new.alvo_user) end;
    select coalesce(jsonb_object_agg(k, coalesce(d -> k, 'null'::jsonb)), '{}'::jsonb) into new.antes from jsonb_object_keys(new.campos) k;
  else new.antes := '{}'::jsonb;
  end if;
  return new;
end $$;
revoke all on function proposta_carimbo() from public, anon, authenticated;
drop trigger if exists trg_proposta_carimbo on propostas_atualizacao;
create trigger trg_proposta_carimbo before insert on propostas_atualizacao for each row execute function proposta_carimbo();
drop trigger if exists trg_auditoria on propostas_atualizacao;
create trigger trg_auditoria after insert or update or delete on propostas_atualizacao for each row execute function registrar_auditoria();

-- Convite aceito: a proposta feita para quem ainda não tinha conta passa a ser da conta nova.
create or replace function convite_propostas_na_conta() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.aceito_em is not null then
    update propostas_atualizacao pa set alvo_user = p.id
      from perfis p where lower(p.email) = new.email and pa.convite_email = new.email and pa.alvo_user is null
        and p.tipo::text = pa.alvo_tipo;
  end if;
  return null;
end $$;
revoke all on function convite_propostas_na_conta() from public, anon, authenticated;
drop trigger if exists trg_convite_propostas on convites;
create trigger trg_convite_propostas after insert or update of aceito_em on convites for each row execute function convite_propostas_na_conta();

-- A proposta que está sendo aplicada (só responder_proposta liga "aplicando", na mesma transação).
create or replace function proposta_aplicando(tipo_ text, dono_ uuid, dados_antes jsonb, dados_depois jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from propostas_atualizacao p where p.aplicando and p.alvo_tipo = tipo_ and p.alvo_user = dono_
    and dados_depois = coalesce(dados_antes, '{}'::jsonb) || coalesce(p.aplicado -> 'campos', '{}'::jsonb))
$$;
revoke all on function proposta_aplicando(text, uuid, jsonb, jsonb) from public, anon, authenticated;

-- Travas da Ficha (v25/v26) com a exceção da proposta aceita: só "dados" muda; o resto fica como estava.
create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' and new.dados is distinct from old.dados and proposta_aplicando('artista', old.user_id, old.dados, new.dados) then
    new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    r := pre_curadoria(new.dados);
    new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    return new;
  end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    new.user_id := old.user_id; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    if eh_adm() and new.dados is distinct from old.dados then
      -- A administração corrige a inscrição direto; a pré-curadoria é recalculada.
      r := pre_curadoria(new.dados);
      new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    else
      new.dados := old.dados;
      new.score := old.score; new.faixa := old.faixa; new.score_detalhe := old.score_detalhe; new.alertas := old.alertas;
    end if;
    if new.status is distinct from old.status then new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status not in ('rascunho', 'ajustes') then
      -- v25: depois de enviada, a artista ainda preenche o que ficou vazio; o resto só muda se a curadoria pedir ajustes.
      if new.dados is distinct from old.dados and old.status::text <> 'encerrada' and so_preenche_vazios(old.dados, new.dados) then
        new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
        new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
        r := pre_curadoria(new.dados);
        new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
        new.atualizado_em := now();
        return new;
      end if;
      raise exception 'Inscrição em análise: aguarde o retorno da curadoria. O que já foi enviado só muda se a curadoria pedir ajustes; campos vazios você preenche direto.';
    end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
  else
    new.parecer := null; new.nota_interna := null; new.avaliado_por := null; new.avaliado_em := null;
    new.criado_em := now(); new.enviado_em := null;
  end if;
  if new.status not in ('rascunho', 'em_curadoria') then
    new.status := coalesce(old.status, 'rascunho');
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status = 'em_curadoria' then new.enviado_em := now(); end if;
  return new;
end $$;
create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' and new.dados is distinct from old.dados and proposta_aplicando('casa', old.user_id, old.dados, new.dados) then
    new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.classificacao := old.classificacao; new.combinados := old.combinados; new.enviado_em := old.enviado_em;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- A administração e a Operações (v26) editam a Ficha direto; o resto da equipe só aplica pedido aprovado.
    if not (eh_adm() or tem_area('operacoes')) and not exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto) then
      new.dados := old.dados;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status::text in ('em_analise', 'habilitada', 'suspensa', 'encerrada') and new.dados is distinct from old.dados
       and (old.status::text in ('suspensa', 'encerrada') or not so_preenche_vazios(old.dados, new.dados)) then
      raise exception 'O que já foi enviado ao Tranquilo muda por "Solicitar atualização". Campos vazios você preenche direto.' using errcode = '42501';
    end if;
    if old.status::text in ('habilitada', 'suspensa', 'encerrada') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

-- Casa habilitada que aceita uma proposta continua habilitada (a proposta só acrescenta; v10 segue valendo no resto).
create or replace function casa_rehabilitar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Só derruba a habilitação o que já era exigido antes; a capacidade sentada (v10) vira aviso para quem já estava habilitada.
  if new.user_id = auth.uid() and new.status = 'habilitada'
    and not exists (select 1 from propostas_atualizacao p where p.aplicando and p.alvo_tipo = 'casa' and p.alvo_user = new.user_id)
    and exists (
    select 1 from jsonb_array_elements_text(coalesce(new.pendencias -> 'habilitacao', '[]')) x where x <> 'Capacidade com público sentado no chão'
  ) then
    new.status := 'incompleto';
  end if;
  return new;
end $$;

-- A pessoa responde: recusa, aceita tudo ou aceita com ajustes ({"campos": {…}, "disponibilidade": […]}).
-- Ajuste só mexe no que foi proposto; valor vazio tira o campo. Aceita → Ficha (dados) e disponibilidade semanal
-- atualizadas na hora (os dias propostos somam aos que a pessoa já marcou).
create or replace function responder_proposta(pid uuid, aceitar boolean, ajustes jsonb default null) returns propostas_atualizacao
language plpgsql security definer set search_path = public as $$
declare p propostas_atualizacao; c jsonb; disp jsonb; k text; v jsonb; it jsonb; ds smallint[]; cid text; ref text; ajustou boolean := false;
begin
  select * into p from propostas_atualizacao where id = pid for update;
  if not found or p.alvo_user is null or not (p.alvo_user = auth.uid() or eh_adm()) then raise exception 'Proposta não encontrada.' using errcode = '42501'; end if;
  if p.status <> 'pendente' then raise exception 'Esta proposta já foi respondida.' using errcode = '22023'; end if;
  if not coalesce(aceitar, false) then
    update propostas_atualizacao set status = 'recusada', respondido_em = now() where id = pid returning * into p;
    return p;
  end if;
  c := p.campos; disp := p.disponibilidade;
  if ajustes is not null and ajustes <> 'null'::jsonb then
    if jsonb_typeof(ajustes) <> 'object' then raise exception 'Ajustes inválidos.' using errcode = '22023'; end if;
    if jsonb_typeof(ajustes -> 'campos') = 'object' then
      for k, v in select * from jsonb_each(ajustes -> 'campos') loop
        if not (p.campos ? k) then raise exception 'Este campo não estava na proposta: %', left(k, 60) using errcode = '22023'; end if;
        if v in ('null'::jsonb, '""'::jsonb, '[]'::jsonb) then c := c - k; else c := jsonb_set(c, array[k], v); end if;
      end loop;
    end if;
    if ajustes ? 'disponibilidade' then
      disp := case when ajustes -> 'disponibilidade' in ('null'::jsonb, '[]'::jsonb) then null else ajustes -> 'disponibilidade' end;
    end if;
    perform proposta_campos_validos(c);
    if not proposta_disp_valida(disp) then raise exception 'Disponibilidade inválida: escolha os dias da semana (domingo a sábado).' using errcode = '22023'; end if;
    ajustou := c is distinct from p.campos or disp is distinct from p.disponibilidade;
  end if;
  update propostas_atualizacao set aplicando = true, aplicado = jsonb_build_object('campos', c, 'disponibilidade', disp) where id = pid;
  if c <> '{}'::jsonb then
    if p.alvo_tipo = 'artista' then
      update inscricoes_artistas set dados = coalesce(dados, '{}'::jsonb) || c where user_id = p.alvo_user;
      if not found then insert into inscricoes_artistas (user_id, dados) values (p.alvo_user, c); end if;
    else
      update cadastros_casas set dados = coalesce(dados, '{}'::jsonb) || c where user_id = p.alvo_user;
      if not found then insert into cadastros_casas (user_id, dados) values (p.alvo_user, c); end if;
    end if;
  end if;
  if p.alvo_tipo = 'casa' then
    ref := coalesce((select vinculo_nome from perfis where id = p.alvo_user),
                    nullif(btrim((select dados ->> 'nome' from cadastros_casas where user_id = p.alvo_user)), ''), p.alvo_ref);
  end if;
  for it in select * from jsonb_array_elements(coalesce(disp, '[]'::jsonb)) loop
    ds := array(select distinct (x #>> '{}')::smallint from jsonb_array_elements(it -> 'dias') x);
    if p.alvo_tipo = 'artista' then
      cid := left(nullif(btrim(it ->> 'cidade'), ''), 120);
      update disponibilidade_semanal set dias = array(select distinct y from unnest(dias || ds) y order by y)
        where user_id = p.alvo_user and lower(coalesce(cidade, '')) = lower(coalesce(cid, ''));
      if not found then insert into disponibilidade_semanal (user_id, cidade, dias) values (p.alvo_user, cid, ds); end if;
    elsif ref is not null then
      update disponibilidade_semanal set dias = array(select distinct y from unnest(dias || ds) y order by y) where lower(casa_ref) = lower(ref);
      if not found then insert into disponibilidade_semanal (casa_ref, dias) values (left(ref, 160), ds); end if;
    end if;
  end loop;
  update propostas_atualizacao set status = case when ajustou then 'ajustada' else 'aceita' end, respondido_em = now(), aplicando = false
    where id = pid returning * into p;
  return p;
end $$;
revoke all on function responder_proposta(uuid, boolean, jsonb) from public, anon;
grant execute on function responder_proposta(uuid, boolean, jsonb) to authenticated;

-- =====================================================================
-- v35: correções de segurança da rodada de testes de 21/11/2026 (pedido da Marina). Idempotente.
-- Testes em tests/seguranca-v35.test.mjs. Nenhum dado é apagado.
-- 1. Casa que dá à Ficha o nome de outra casa ("Rooftap", "Rooftap (teste)") não é habilitada: a conta só se liga
--    pelo nome se ninguém mais é dono dele (outra conta de casa ligada, ou rastro de outra conta de casa na equipe,
--    na disponibilidade, na trilha ou na campanha com o mesmo nome). Conta já ligada nunca muda de casa ao renomear.
-- 2. Proposta aceita só mexe na disponibilidade da casa ligada à conta (perfis.vinculo_nome), nunca pelo nome da Ficha.
-- 3. Áreas da equipe valem no banco, não só na tela: Operações decide as casas (status, classificação, parecer,
--    combinados, pedidos de atualização) e gera/cancela contrato de casa; Agenda decide as artistas, cria e muda as
--    datas do portal e gera/cancela contrato de artista. Administração sempre; equipe sem área marcada faz tudo (como antes).
--    Ver continua igual para toda a equipe. Os dados de repasse da casa (rep_*) só mudam pela própria casa (pedido de
--    atualização aprovado ou proposta aceita) ou pela administração.
-- 4. Filtro de links: recusa caracteres de controle e esquemas fora de http, https, mailto e tel (inclusive
--    "java<tab>script:" e "java<quebra de linha>script:", que o navegador junta).
-- 5. Assinatura do contrato guarda o X-Forwarded-For inteiro (o primeiro item a própria pessoa consegue inventar).
-- 6. Funcionário da casa (conta de casa com função) vê as datas do portal da própria casa.
-- Encerrar uma Ficha desliga a equipe da casa pelo vínculo da conta, não pelo nome escrito na Ficha (mesmo problema do item 1).
-- =====================================================================

-- ---------- 3. áreas ----------
-- true para a administração; para a equipe, se a área é dela ou se ela não tem área marcada (vê e faz tudo, como antes).
create or replace function area_ok(a text) returns boolean
language sql stable security definer set search_path = public as $$
  select eh_adm() or exists (select 1 from perfis where id = auth.uid() and tipo = 'equipe'
    and (coalesce(cardinality(areas), 0) = 0 or a = any(areas)))
$$;
revoke all on function area_ok(text) from public, anon;
grant execute on function area_ok(text) to authenticated;

-- Contrato de casa é da Operações; de artista (ou qualquer outra conta), da Agenda. Mesma regra de conferir_contrato (v28).
create or replace function area_ok_contrato(conta uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select area_ok(case when (select tipo::text from perfis where id = conta) = 'casa' then 'operacoes' else 'agenda' end)
$$;
revoke all on function area_ok_contrato(uuid) from public, anon;
grant execute on function area_ok_contrato(uuid) to authenticated;

drop policy if exists contratos_criar on contratos;
create policy contratos_criar on contratos for insert with check (eh_equipe() and area_ok_contrato(user_id) and criado_por = auth.uid() and status = 'enviado'
  and assinado_em is null and texto_final is null and lido_fim_em is null and dados = '{}'::jsonb
  and conferido_em is null and conferido_por is null and devolvido_em is null and devolvido_por is null and devolvido_motivo is null);
drop policy if exists contratos_cancelar on contratos;
create policy contratos_cancelar on contratos for update using (eh_equipe() and area_ok_contrato(user_id) and status = 'enviado')
  with check (eh_equipe() and area_ok_contrato(user_id) and status = 'cancelado');

-- Datas do portal: só a Agenda (ou adm, ou equipe sem área) cria e muda.
drop policy if exists dp_criar on datas_portal;
create policy dp_criar on datas_portal for insert with check (eh_equipe() and area_ok('agenda'));
drop policy if exists dp_editar on datas_portal;
create policy dp_editar on datas_portal for update using (eh_equipe() and area_ok('agenda')) with check (eh_equipe() and area_ok('agenda'));

-- Dados de repasse da casa (src/conta.js, F_CASA, "Dados para repasses"): ficam como estavam.
create or replace function manter_repasse(antes jsonb, depois jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select (coalesce(depois, '{}'::jsonb) - array['rep_titular', 'rep_documento', 'rep_banco', 'rep_tipo', 'rep_agencia', 'rep_conta', 'rep_pix'])
    || coalesce((select jsonb_object_agg(k, antes -> k) from unnest(array['rep_titular', 'rep_documento', 'rep_banco', 'rep_tipo', 'rep_agencia', 'rep_conta', 'rep_pix']) k
                 where antes ? k), '{}'::jsonb)
$$;
revoke all on function manter_repasse(jsonb, jsonb) from public, anon, authenticated;

-- antes_casa (última versão, v34) com as áreas e os dados de repasse.
create or replace function antes_casa() returns trigger
language plpgsql security definer set search_path = public as $$
declare aplicando_pedido boolean;
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' and new.dados is distinct from old.dados and proposta_aplicando('casa', old.user_id, old.dados, new.dados) then
    new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.classificacao := old.classificacao; new.combinados := old.combinados; new.enviado_em := old.enviado_em;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  -- Sem conta logada: o próprio sistema (chave de serviço, migração).
  if auth.uid() is null then new.pendencias := pendencias_casa(new.dados); return new; end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    -- v35: decidir a casa é da Operações (ou da administração, ou da equipe sem área marcada).
    if (new.status is distinct from old.status or new.classificacao is distinct from old.classificacao or new.parecer is distinct from old.parecer)
       and not area_ok('operacoes') then
      raise exception 'Habilitar, pedir ajustes, suspender, encerrar, classificar e escrever o parecer da casa é da área de Operações (ou da administração).' using errcode = '42501';
    end if;
    aplicando_pedido := exists (select 1 from solicitacoes_ficha s where s.casa_id = new.id and s.aplicando and new.dados = coalesce(old.dados, '{}'::jsonb) || s.proposto);
    -- A administração e a Operações (v26) editam a Ficha direto; o resto da equipe só aplica pedido aprovado.
    -- v35: a Operações não muda os dados de repasse (só a casa, por pedido aprovado, ou a administração).
    if not eh_adm() and not aplicando_pedido then
      if tem_area('operacoes') then new.dados := manter_repasse(old.dados, new.dados);
      else new.dados := old.dados; end if;
    end if;
    new.user_id := old.user_id; new.enviado_em := old.enviado_em;
    if new.status is distinct from old.status or new.classificacao is distinct from old.classificacao then
      new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    new.pendencias := pendencias_casa(new.dados);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.parecer := old.parecer; new.nota_interna := old.nota_interna; new.classificacao := old.classificacao;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.enviado_em := old.enviado_em;
    new.combinados := old.combinados;
    if old.status::text in ('em_analise', 'habilitada', 'suspensa', 'encerrada') and new.dados is distinct from old.dados
       and (old.status::text in ('suspensa', 'encerrada') or not so_preenche_vazios(old.dados, new.dados)) then
      raise exception 'O que já foi enviado ao Tranquilo muda por "Solicitar atualização". Campos vazios você preenche direto.' using errcode = '42501';
    end if;
    if old.status::text in ('habilitada', 'suspensa', 'encerrada') then new.status := old.status;
    elsif new.status not in ('rascunho', 'em_analise') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.classificacao := null; new.combinados := null;
    new.avaliado_por := null; new.avaliado_em := null; new.enviado_em := null;
    if new.status not in ('rascunho', 'em_analise') then new.status := 'rascunho'; end if;
  end if;
  new.pendencias := pendencias_casa(new.dados);
  if new.status = 'em_analise' then
    if jsonb_array_length(new.pendencias -> 'habilitacao') > 0 then new.status := 'incompleto';
    else new.enviado_em := now(); end if;
  end if;
  return new;
end $$;

-- antes_inscricao (última versão, v34): aprovar, reprovar, pedir ajustes, encerrar e o parecer da artista são da Agenda.
create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' and new.dados is distinct from old.dados and proposta_aplicando('artista', old.user_id, old.dados, new.dados) then
    new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    r := pre_curadoria(new.dados);
    new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    return new;
  end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    if (new.status is distinct from old.status or new.parecer is distinct from old.parecer) and not area_ok('agenda') then
      raise exception 'Aprovar, reprovar, pedir ajustes, encerrar e escrever o parecer da artista é da área de Agenda (ou da administração).' using errcode = '42501';
    end if;
    new.user_id := old.user_id; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    if eh_adm() and new.dados is distinct from old.dados then
      -- A administração corrige a inscrição direto; a pré-curadoria é recalculada.
      r := pre_curadoria(new.dados);
      new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    else
      new.dados := old.dados;
      new.score := old.score; new.faixa := old.faixa; new.score_detalhe := old.score_detalhe; new.alertas := old.alertas;
    end if;
    if new.status is distinct from old.status then new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status not in ('rascunho', 'ajustes') then
      -- v25: depois de enviada, a artista ainda preenche o que ficou vazio; o resto só muda se a curadoria pedir ajustes.
      if new.dados is distinct from old.dados and old.status::text <> 'encerrada' and so_preenche_vazios(old.dados, new.dados) then
        new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
        new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
        r := pre_curadoria(new.dados);
        new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
        new.atualizado_em := now();
        return new;
      end if;
      raise exception 'Inscrição em análise: aguarde o retorno da curadoria. O que já foi enviado só muda se a curadoria pedir ajustes; campos vazios você preenche direto.';
    end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
  else
    new.parecer := null; new.nota_interna := null; new.avaliado_por := null; new.avaliado_em := null;
    new.criado_em := now(); new.enviado_em := null;
  end if;
  if new.status not in ('rascunho', 'em_curadoria') then
    new.status := coalesce(old.status, 'rascunho');
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status = 'em_curadoria' then new.enviado_em := now(); end if;
  return new;
end $$;

-- Pedidos de atualização da Ficha e combinados: Operações (ou adm, ou equipe sem área).
create or replace function responder_solicitacao_ficha(sid uuid, aprovar boolean, resposta_ text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s solicitacoes_ficha;
begin
  if not eh_equipe() then raise exception 'Só a equipe do Tranquilo responde as solicitações.'; end if;
  if not area_ok('operacoes') then raise exception 'Os pedidos de atualização da Ficha são respondidos pela área de Operações (ou pela administração).' using errcode = '42501'; end if;
  select * into s from solicitacoes_ficha where id = sid for update;
  if not found or s.status <> 'pendente' then raise exception 'Esta solicitação não está mais pendente.'; end if;
  if aprovar then
    update solicitacoes_ficha set aplicando = true where id = sid;
    update cadastros_casas set dados = coalesce(dados, '{}'::jsonb) || s.proposto where id = s.casa_id;
  end if;
  update solicitacoes_ficha set status = case when aprovar then 'aprovada' else 'recusada' end,
    revisado_por = auth.uid(), revisado_em = now(), resposta = left(nullif(btrim(resposta_), ''), 1000), aplicando = false
  where id = sid;
end $$;

create or replace function definir_combinados(cid uuid, c jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_equipe() then raise exception 'Só a equipe do Tranquilo registra os combinados.'; end if;
  if not area_ok('operacoes') then raise exception 'Os combinados da parceria são registrados pela área de Operações (ou pela administração).' using errcode = '42501'; end if;
  if jsonb_typeof(c) <> 'object' then raise exception 'Combinados inválidos.'; end if;
  update cadastros_casas set combinados = c where id = cid;
end $$;

-- ---------- 1. nome de casa que já tem dona ----------
-- true quando o nome (pela chave_casa: sem acento, maiúsculas, "TESTE · " e "(teste)") já é de outra conta de casa:
-- outra conta dona ligada a ele, ou equipe, disponibilidade, trilha ou campanha marcadas por outra conta de casa.
-- Trilha e campanha criadas só pela Central (nada marcado pela casa ainda) não contam: são da casa nova que vai entrar.
create or replace function casa_nome_ocupado(nome_casa text, conta uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with k as (select chave_casa(nome_casa) c), outras as (select id from perfis where tipo = 'casa' and id <> conta)
  select (select c from k) is not null and (
    exists (select 1 from perfis p where p.tipo = 'casa' and p.id <> conta and p.funcoes is null and chave_casa(p.vinculo_nome) = (select c from k))
    or exists (select 1 from equipe_casa e where e.criado_por in (select id from outras) and chave_casa(e.casa_ref) = (select c from k))
    or exists (select 1 from disponibilidade_casa d where d.atualizado_por in (select id from outras) and chave_casa(d.casa_ref) = (select c from k))
    or exists (select 1 from disponibilidade_semanal d where d.casa_ref is not null and d.atualizado_por in (select id from outras) and chave_casa(d.casa_ref) = (select c from k))
    or exists (select 1 from trilha_marcos m where m.feito_por in (select id from outras) and chave_casa(m.casa_ref) = (select c from k))
    or exists (select 1 from campanhas ca join campanha_itens i on i.campanha_id = ca.id join campanha_feitos f on f.item_id = i.id
               where f.feito_por in (select id from outras) and chave_casa(ca.casa_ref) = (select c from k)))
$$;
revoke all on function casa_nome_ocupado(text, uuid) from public, anon, authenticated;

-- Ao habilitar: liga a conta dona da Ficha (sem vínculo ainda) ao nome da casa, se o nome não é de outra conta.
-- Conta que já tem vínculo continua com ele (renomear a Ficha não muda a casa da conta).
create or replace function casa_ligar_conta() returns trigger
language plpgsql security definer set search_path = public as $$
declare nome_casa text := left(nullif(trim(new.dados ->> 'nome'), ''), 160);
begin
  if new.status = 'habilitada' and (tg_op = 'INSERT' or old.status is distinct from 'habilitada') and nome_casa is not null
     and exists (select 1 from perfis where id = new.user_id and tipo = 'casa' and funcoes is null and vinculo_nome is null) then
    if casa_nome_ocupado(nome_casa, new.user_id) then
      raise exception 'Já existe uma casa com esse nome na rede: confira com a casa antes de habilitar.' using errcode = 'check_violation';
    end if;
    update perfis set vinculo_nome = nome_casa
      where id = new.user_id and tipo = 'casa' and funcoes is null and vinculo_nome is null;
  end if;
  return null;
end $$;
revoke all on function casa_ligar_conta() from public, anon, authenticated;
drop trigger if exists trg_casa_ligar_conta on cadastros_casas;
create trigger trg_casa_ligar_conta after insert or update of status on cadastros_casas for each row execute function casa_ligar_conta();

-- Encerrar a casa desliga a equipe dela pelo vínculo da conta, nunca pelo nome escrito na Ficha
-- (uma Ficha sem vínculo com o nome de outra casa desligaria a equipe da outra).
create or replace function apos_encerrar() returns trigger
language plpgsql security definer set search_path = public as $$
declare ref text;
begin
  if new.status::text <> 'encerrada' or old.status::text = 'encerrada' then return new; end if;
  if tg_table_name = 'cadastros_casas' then
    select nullif(vinculo_nome, '') into ref from perfis where id = new.user_id and tipo = 'casa' and funcoes is null;
    if ref is not null then
      update perfis set codigo_acesso = null, vinculo_nome = null, funcoes = null
        where funcoes is not null and lower(vinculo_nome) = lower(ref) and id <> new.user_id;
      update convites set aceito_em = now() where aceito_em is null and lower(vinculo_nome) = lower(ref);
    end if;
  else
    update perfis set codigo_acesso = null, vinculo_nome = null where id = new.user_id;
  end if;
  return new;
end $$;
revoke all on function apos_encerrar() from public, anon, authenticated;

-- ---------- 2. proposta aceita: disponibilidade só da casa ligada à conta ----------
-- Conta de casa sem vínculo: os campos da Ficha são aplicados, a disponibilidade não (fica o aviso em "aplicado").
create or replace function responder_proposta(pid uuid, aceitar boolean, ajustes jsonb default null) returns propostas_atualizacao
language plpgsql security definer set search_path = public as $$
declare p propostas_atualizacao; c jsonb; disp jsonb; k text; v jsonb; it jsonb; ds smallint[]; cid text; ref text; ajustou boolean := false; aviso text;
begin
  select * into p from propostas_atualizacao where id = pid for update;
  -- v42: o empresário responde pelo artista que representa.
  if not found or p.alvo_user is null or not (represento(p.alvo_user) or eh_adm()) then raise exception 'Proposta não encontrada.' using errcode = '42501'; end if;
  if p.status <> 'pendente' then raise exception 'Esta proposta já foi respondida.' using errcode = '22023'; end if;
  if not coalesce(aceitar, false) then
    update propostas_atualizacao set status = 'recusada', respondido_em = now() where id = pid returning * into p;
    return p;
  end if;
  c := p.campos; disp := p.disponibilidade;
  if ajustes is not null and ajustes <> 'null'::jsonb then
    if jsonb_typeof(ajustes) <> 'object' then raise exception 'Ajustes inválidos.' using errcode = '22023'; end if;
    if jsonb_typeof(ajustes -> 'campos') = 'object' then
      for k, v in select * from jsonb_each(ajustes -> 'campos') loop
        if not (p.campos ? k) then raise exception 'Este campo não estava na proposta: %', left(k, 60) using errcode = '22023'; end if;
        if v in ('null'::jsonb, '""'::jsonb, '[]'::jsonb) then c := c - k; else c := jsonb_set(c, array[k], v); end if;
      end loop;
    end if;
    if ajustes ? 'disponibilidade' then
      disp := case when ajustes -> 'disponibilidade' in ('null'::jsonb, '[]'::jsonb) then null else ajustes -> 'disponibilidade' end;
    end if;
    perform proposta_campos_validos(c);
    if not proposta_disp_valida(disp) then raise exception 'Disponibilidade inválida: escolha os dias da semana (domingo a sábado).' using errcode = '22023'; end if;
    ajustou := c is distinct from p.campos or disp is distinct from p.disponibilidade;
  end if;
  -- v35: a casa é só a do vínculo da conta (nunca o nome escrito na Ficha nem o da proposta).
  if p.alvo_tipo = 'casa' then
    ref := (select vinculo_nome from perfis where id = p.alvo_user and tipo = 'casa' and funcoes is null);
    if ref is null and coalesce(jsonb_array_length(disp), 0) > 0 then
      aviso := 'Disponibilidade não aplicada: a conta ainda não está ligada à casa (a Central liga ao habilitar a Ficha).';
      raise notice '%', aviso;
      disp := null;
    end if;
  end if;
  update propostas_atualizacao set aplicando = true,
    aplicado = jsonb_build_object('campos', c, 'disponibilidade', disp) || case when aviso is null then '{}'::jsonb else jsonb_build_object('aviso', aviso) end
    where id = pid;
  if c <> '{}'::jsonb then
    if p.alvo_tipo = 'artista' then
      update inscricoes_artistas set dados = coalesce(dados, '{}'::jsonb) || c where user_id = p.alvo_user;
      if not found then insert into inscricoes_artistas (user_id, dados) values (p.alvo_user, c); end if;
    else
      update cadastros_casas set dados = coalesce(dados, '{}'::jsonb) || c where user_id = p.alvo_user;
      if not found then insert into cadastros_casas (user_id, dados) values (p.alvo_user, c); end if;
    end if;
  end if;
  for it in select * from jsonb_array_elements(coalesce(disp, '[]'::jsonb)) loop
    ds := array(select distinct (x #>> '{}')::smallint from jsonb_array_elements(it -> 'dias') x);
    if p.alvo_tipo = 'artista' then
      cid := left(nullif(btrim(it ->> 'cidade'), ''), 120);
      update disponibilidade_semanal set dias = array(select distinct y from unnest(dias || ds) y order by y)
        where user_id = p.alvo_user and lower(coalesce(cidade, '')) = lower(coalesce(cid, ''));
      if not found then insert into disponibilidade_semanal (user_id, cidade, dias) values (p.alvo_user, cid, ds); end if;
    elsif ref is not null then
      update disponibilidade_semanal set dias = array(select distinct y from unnest(dias || ds) y order by y) where lower(casa_ref) = lower(ref);
      if not found then insert into disponibilidade_semanal (casa_ref, dias) values (left(ref, 160), ds); end if;
    end if;
  end loop;
  update propostas_atualizacao set status = case when ajustou then 'ajustada' else 'aceita' end, respondido_em = now(), aplicando = false
    where id = pid returning * into p;
  return p;
end $$;
revoke all on function responder_proposta(uuid, boolean, jsonb) from public, anon;
grant execute on function responder_proposta(uuid, boolean, jsonb) to authenticated;

-- ---------- 4. links ----------
-- O navegador apaga tab e quebra de linha dentro do link e espaços no começo: "java<tab>script:" vira "javascript:".
-- Recusa: caractere de controle (menos tab e quebra de linha, que aparecem em texto longo); javascript:, data:,
-- vbscript: e file: de qualquer jeito; e outro esquema (fora http, https, mailto e tel) colado no resto, como
-- "intent:..." ou "ms-msdt:...". "Sexta: 20h" (com espaço depois dos dois-pontos) é texto e passa.
create or replace function link_perigoso(t text) returns boolean
language plpgsql immutable set search_path = public as $$
declare s text; esquema text;
begin
  if t is null then return false; end if;
  s := regexp_replace(t, '[\t\n\r]', '', 'g');
  if s ~ '[[:cntrl:]]' then return true; end if;
  s := lower(regexp_replace(s, '^[[:space:]]+', ''));
  esquema := substring(s from '^([a-z][a-z0-9+.-]*):');
  if esquema is null or esquema in ('http', 'https', 'mailto', 'tel') then return false; end if;
  -- Só os esquemas que executam ou leem coisas no navegador são recusados. Texto comum com dois-pontos
  -- ("Obs:texto", "Sexta:20h") passa: a tela também só monta link com http(s), e-mail ou telefone.
  return esquema in ('javascript', 'data', 'vbscript', 'file');
end $$;
grant execute on function link_perigoso(text) to authenticated;

create or replace function sem_link_perigoso() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.dados is not null and exists (
    select 1 from jsonb_path_query(new.dados, 'lax $.** ? (@.type() == "string")') v
    where link_perigoso(v #>> '{}')
  ) then
    raise exception 'Link inválido: use um endereço que comece com http:// ou https://.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function sem_link_perigoso() from public, anon, authenticated;

-- ---------- 5. IP da assinatura ----------
-- Guarda o X-Forwarded-For inteiro (até 300 letras): o primeiro item quem assina consegue inventar; os seguintes são
-- os que os servidores do caminho acrescentaram. O resto da função é igual à v7.
create or replace function assinar_contrato(cid uuid, nome text, h text) returns contratos language plpgsql security definer set search_path = public as $$
declare c contratos; t text; hd json; falta text;
begin
  select * into c from contratos where id = cid and user_id = auth.uid() and status = 'enviado' for update;
  if not found then raise exception 'Contrato não encontrado ou já assinado.'; end if;
  select string_agg(x->>'rotulo', ', ') into falta from jsonb_array_elements(c.campos) x where coalesce(btrim(c.dados->>(x->>'chave')), '') = '';
  if falta is not null then raise exception 'Faltam dados — preencha antes de assinar: %.', falta; end if;
  if c.lido_fim_em is null then raise exception 'Leia o contrato até o fim antes de assinar.'; end if;
  nome := btrim(regexp_replace(coalesce(nome, ''), '\s+', ' ', 'g'));
  if length(nome) < 5 or nome !~ '\s' then raise exception 'Digite o seu nome completo para assinar (é a sua assinatura).'; end if;
  t := contrato_texto(c.texto, c.campos, c.dados);
  if encode(sha256(convert_to(t, 'UTF8')), 'hex') <> lower(coalesce(h, '')) then raise exception 'O contrato mudou enquanto você lia. Recarregue a página e leia de novo.'; end if;
  begin hd := current_setting('request.headers', true)::json; exception when others then hd := null; end;
  update contratos set status = 'assinado', texto_final = t, hash = lower(h), assinado_nome = left(nome, 160), assinado_em = now(),
    ip = left(btrim(coalesce(hd->>'x-forwarded-for', hd->>'x-real-ip', '')), 300), navegador = left(hd->>'user-agent', 300)
  where id = cid returning * into c;
  return c;
end $$;
revoke all on function assinar_contrato(uuid, text, text) from public, anon;
grant execute on function assinar_contrato(uuid, text, text) to authenticated;

-- ---------- 6. funcionário da casa vê as datas da casa ----------
-- Data da casa da conta logada (dona ou funcionário): pelo nome da casa na data ou pela Ficha cuja dona tem o mesmo vínculo.
create or replace function data_da_minha_casa(cid uuid, nome_data text) returns boolean
language sql stable security definer set search_path = public as $$
  select minha_casa_ref() is not null and (
    lower(nome_data) = lower(minha_casa_ref())
    or exists (select 1 from cadastros_casas c join perfis p on p.id = c.user_id
               where c.id = cid and p.tipo = 'casa' and p.funcoes is null and lower(p.vinculo_nome) = lower(minha_casa_ref())))
$$;
revoke all on function data_da_minha_casa(uuid, text) from public, anon;
grant execute on function data_da_minha_casa(uuid, text) to authenticated;
drop policy if exists dp_ler on datas_portal;
create policy dp_ler on datas_portal for select using (
  eh_equipe()
  or exists (select 1 from cadastros_casas c where c.id = casa_id and c.user_id = auth.uid())
  or exists (select 1 from jsonb_array_elements(artistas) a where a ->> 'user_id' = auth.uid()::text)
  or data_da_minha_casa(casa_id, casa_nome)
);

-- =====================================================================
-- v36: autoavaliação (pedido da Marina, 24/11/2026). A administração libera, pessoa por pessoa, que cada um da equipe veja
-- os próprios números e sugestões de evolução ("Sua evolução"). Sem a liberação, só a adm vê o Desempenho. Idempotente.
-- =====================================================================
create table if not exists autoavaliacao (
  user_id uuid primary key references perfis (id) on delete cascade,
  liberado_em timestamptz not null default now(),
  liberado_por uuid default auth.uid() references perfis (id) on delete set null
);
alter table autoavaliacao enable row level security;
revoke all on autoavaliacao from anon, authenticated;
grant select, insert, delete on autoavaliacao to authenticated;
drop policy if exists autoav_ler on autoavaliacao;
create policy autoav_ler on autoavaliacao for select using (user_id = auth.uid() or eh_adm());
drop policy if exists autoav_liberar on autoavaliacao;
create policy autoav_liberar on autoavaliacao for insert with check (eh_adm() and exists (select 1 from perfis p where p.id = user_id and p.tipo = 'equipe'));
drop policy if exists autoav_tirar on autoavaliacao;
create policy autoav_tirar on autoavaliacao for delete using (eh_adm());
drop trigger if exists trg_auditoria on autoavaliacao;
create trigger trg_auditoria after insert or update or delete on autoavaliacao for each row execute function registrar_auditoria();

-- =====================================================================
-- v38: "Seja uma casa parceira" (briefing do Thales, 30/11/2026). Prospecção passiva: formulário público, sem login,
-- com nota A/B/C automática (a mesma régua de src/candidatura.js) e origem de cada inscrição (campanha, canal, indicação).
-- Quem não tem conta só ENVIA (função enviar_candidatura); ler e trabalhar a fila é de Operações (Gui) e da adm. Idempotente.
-- =====================================================================
create table if not exists candidaturas_casas (
  id uuid primary key default gen_random_uuid(),
  criado_em timestamptz not null default now(),
  dados jsonb not null check (jsonb_typeof(dados) = 'object' and pg_column_size(dados) < 20000),
  origem jsonb not null default '{}' check (jsonb_typeof(origem) = 'object' and pg_column_size(origem) < 2000),
  cidade text,
  score int not null default 0,
  faixa text not null default 'C' check (faixa in ('A', 'B', 'C')),
  motivos jsonb not null default '[]',
  alertas jsonb not null default '[]',
  status text not null default 'nova' check (status in ('nova', 'conversa', 'qualificada', 'fechada', 'descartada')),
  nota text check (nota is null or length(nota) <= 2000),
  atualizado_por uuid references perfis (id) on delete set null,
  atualizado_em timestamptz
);
create index if not exists cand_casas_fila on candidaturas_casas (status, faixa, score desc);
alter table candidaturas_casas enable row level security;
revoke all on candidaturas_casas from anon, authenticated;
grant select, update on candidaturas_casas to authenticated;
drop policy if exists cand_ler on candidaturas_casas;
-- Marketing também lê (01/12/2026, pedido da Marina): o Bruno acompanha a captação de casas da campanha. Só Operações (e a adm) trabalha a fila.
create policy cand_ler on candidaturas_casas for select using (tem_area('operacoes') or tem_area('marketing'));
drop policy if exists cand_trabalhar on candidaturas_casas;
create policy cand_trabalhar on candidaturas_casas for update using (tem_area('operacoes')) with check (tem_area('operacoes'));
drop trigger if exists trg_auditoria on candidaturas_casas;
create trigger trg_auditoria after insert or update or delete on candidaturas_casas for each row execute function registrar_auditoria();

-- Só status e nota mudam depois de enviada (a resposta e a nota originais ficam como chegaram).
create or replace function proteger_candidatura() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.id := old.id; new.criado_em := old.criado_em; new.dados := old.dados; new.origem := old.origem; new.cidade := old.cidade;
  new.score := old.score; new.faixa := old.faixa; new.motivos := old.motivos; new.alertas := old.alertas;
  new.atualizado_por := auth.uid(); new.atualizado_em := now();
  return new;
end $$;
drop trigger if exists trg_proteger_candidatura on candidaturas_casas;
create trigger trg_proteger_candidatura before update on candidaturas_casas for each row execute function proteger_candidatura();

-- Régua v1 (espelho de src/candidatura.js: mudar nos dois). Eliminatórias → C; soma até 100; A ≥ 65, B ≥ 45.
create or replace function pontuar_candidatura(d jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare p int := 0; m jsonb := '[]'; a jsonb := '[]'; n int; cap numeric; cid text; rede boolean;
  rec jsonb := coalesce(d -> 'recursos', '[]'); eq jsonb := coalesce(d -> 'equipe', '[]'); com jsonb := coalesce(d -> 'comunidade', '[]');
begin
  if jsonb_typeof(rec) <> 'array' then rec := '[]'; end if; if jsonb_typeof(eq) <> 'array' then eq := '[]'; end if; if jsonb_typeof(com) <> 'array' then com := '[]'; end if;
  if d ->> 'modelo' = 'nao' then a := a || to_jsonb('Disse que não é o modelo de parceria que procura.'::text); end if;
  if d ->> 'publico' = 'nao' then a := a || to_jsonb('Precisa de público maior que 80 a 120 pessoas.'::text); end if;
  n := case d ->> 'tipo' when 'cafe_bar' then 20 when 'casa_shows' then 15 when 'eventos' then 8 when 'outro' then 5 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' tipo de negócio'); end if;
  cap := case when coalesce(d ->> 'capacidade', '') ~ '^\d{1,6}(\.\d+)?$' then (d ->> 'capacidade')::numeric else 0 end;
  n := case when cap >= 60 and cap <= 150 then 15 when (cap >= 40 and cap < 60) or (cap > 150 and cap <= 250) then 8 when cap > 0 then 2 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' capacidade em pé: ' || cap::int); end if;
  n := case d ->> 'modelo' when 'sim' then 15 when 'desenvolver' then 8 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' assume a operação local'); end if;
  n := case d ->> 'publico' when 'sim' then 10 when 'possivelmente' then 6 when 'avaliar' then 3 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' público de 80 a 120 faz sentido'); end if;
  n := least(10, (case when rec ? 'som' then 4 else 0 end) + (case when rec ? 'luz' then 2 else 0 end) + (case when rec ? 'forn_som' or rec ? 'forn_luz' then 2 else 0 end)
    + (case when rec ? 'mobiliario' then 2 else 0 end) + (case when rec ? 'experiencia' then 3 else 0 end));
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' estrutura para shows'); end if;
  n := least(12, (case d ->> 'responsavel' when 'produtor' then 8 when 'gerente' then 6 when 'proprietario' then 6 when 'contratar' then 1 else 0 end)
    + (case when eq ? 'social' then 3 else 0 end) + (case when eq ? 'produtor' then 3 else 0 end));
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' responsável e equipe'); end if;
  n := case d ->> 'frequencia' when '4-7' then 10 when '8-11' then 10 when '12-18' then 8 when '18+' then 6 when '1-3' then 4 when 'nao_sei' then 2 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' frequência mensal'); end if;
  n := case d ->> 'antecedencia' when '3m' then 8 when '2m' then 7 when '1m' then 4 when 'nao_sei' then 2 when 'menos' then 1 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' antecedência'); end if;
  n := case d ->> 'implantacao' when 'progressivo' then 8 when 'consolidada' then 6 when 'resultado' then 2 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' visão de implantação'); end if;
  n := least(6, 2 * (select count(*) from jsonb_array_elements_text(com) x where x <> 'nenhuma')::int);
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' comunidade própria'); end if;
  cid := lower(unaccent_simples(split_part(coalesce(d ->> 'cidade_uf', ''), '/', 1)));
  rede := cid <> '' and exists (select 1 from unnest(array['são paulo','belo horizonte','rio de janeiro','brasília','curitiba','florianópolis','porto alegre',
    'campinas','santos','santo andré','sorocaba','itajaí','salvador','recife']) c where unaccent_simples(c) = cid);
  if rede then p := p + 5; m := m || to_jsonb('+5 cidade já na rede do Tranquilo'::text); end if;
  p := least(100, p);
  return jsonb_build_object('score', p, 'faixa', case when jsonb_array_length(a) > 0 then 'C' when p >= 65 then 'A' when p >= 45 then 'B' else 'C' end, 'motivos', m, 'alertas', a, 'rede', rede);
end $$;

-- Sem a extensão unaccent: troca só os acentos do português.
create or replace function unaccent_simples(t text) returns text
language sql immutable as $$
  select translate(lower(trim(coalesce(t, ''))), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
$$;

-- Envio público (sem conta). Valida o mínimo, limita abuso (mesmo WhatsApp: 1 por hora; total: 300 por dia) e devolve
-- só um "recebido" (a nota fica para a equipe).
create or replace function enviar_candidatura(d jsonb, o jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare wa text := regexp_replace(coalesce(d ->> 'whatsapp', ''), '\D', '', 'g'); r jsonb; novo uuid;
begin
  if jsonb_typeof(d) <> 'object' or pg_column_size(d) > 20000 then raise exception 'Formulário inválido.'; end if;
  if coalesce(trim(d ->> 'nome_espaco'), '') = '' or coalesce(trim(d ->> 'cidade_uf'), '') = '' or coalesce(trim(d ->> 'nome'), '') = ''
     or length(wa) < 10 or coalesce(d ->> 'tipo', '') = '' or coalesce(d ->> 'modelo', '') = '' then
    raise exception 'Preencha nome do espaço, cidade, seu nome, WhatsApp com DDD, tipo de negócio e o modelo de parceria.';
  end if;
  if d ->> 'privacidade' is distinct from 'sim' then raise exception 'Para enviar, aceite o aviso de privacidade.'; end if;
  if exists (select 1 from candidaturas_casas where regexp_replace(coalesce(dados ->> 'whatsapp', ''), '\D', '', 'g') = wa and criado_em > now() - interval '1 hour') then
    raise exception 'Recebemos uma inscrição com este WhatsApp há pouco. Se quiser corrigir algo, fale com a gente.';
  end if;
  if (select count(*) from candidaturas_casas where criado_em > now() - interval '1 day') >= 300 then
    raise exception 'Muitas inscrições hoje. Tente de novo amanhã.';
  end if;
  if o is null or jsonb_typeof(o) <> 'object' or pg_column_size(o) > 2000 then o := '{}'; end if;
  r := pontuar_candidatura(d);
  insert into candidaturas_casas (dados, origem, cidade, score, faixa, motivos, alertas)
  values (d, o, left(split_part(d ->> 'cidade_uf', '/', 1), 120), (r ->> 'score')::int, r ->> 'faixa', r -> 'motivos', r -> 'alertas')
  returning id into novo;
  return jsonb_build_object('ok', true, 'id', novo);
end $$;
revoke all on function enviar_candidatura(jsonb, jsonb) from public;
grant execute on function enviar_candidatura(jsonb, jsonb) to anon, authenticated;
revoke all on function pontuar_candidatura(jsonb) from public, anon;
grant execute on function pontuar_candidatura(jsonb) to authenticated;

-- =====================================================================
-- v39: candidatas no Notion e parecer por IA (pedido do Thales, 30/11/2026). O processo scripts/sincronizar-candidatas.mjs
-- cria a página de cada inscrição na base "Candidatas — Seja uma casa parceira" do Notion e guarda aqui o link e, se houver
-- chave de IA, o parecer escrito por ela. Idempotente.
-- =====================================================================
alter table candidaturas_casas add column if not exists notion_page text;
alter table candidaturas_casas add column if not exists notion_em timestamptz;
alter table candidaturas_casas add column if not exists parecer_ia text check (parecer_ia is null or length(parecer_ia) <= 3000);
create or replace function proteger_candidatura() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.id := old.id; new.criado_em := old.criado_em; new.dados := old.dados; new.origem := old.origem; new.cidade := old.cidade;
  new.score := old.score; new.faixa := old.faixa; new.motivos := old.motivos; new.alertas := old.alertas;
  -- Link do Notion e parecer da IA: só o processo do servidor grava (sem usuário logado).
  if auth.uid() is not null then new.notion_page := old.notion_page; new.notion_em := old.notion_em; new.parecer_ia := old.parecer_ia;
    new.atualizado_por := auth.uid(); new.atualizado_em := now(); end if;
  return new;
end $$;

-- =====================================================================
-- v40: revisão de segurança de 30/11/2026 (pentest autorizado pela Marina). Idempotente. Testes: tests/seguranca-v40.test.mjs.
-- 1. Diário de uso: a equipe lê o próprio uso ("Seu histórico") e os relatos ("Ajude a melhorar"); o uso dos colegas
--    (base do Desempenho) é só da administração. Cópia dos registros do Supabase (e-mails e IPs): só a administração.
-- 2. Modelos de contrato: a equipe lê; criar e mudar o texto é de Agenda, Operações, equipe sem área e adm (não Marketing),
--    a mesma regra das telas.
-- 3. "Seja parceira": o envio público grava só os campos do formulário, com tipo e tamanho do formulário (lista vira
--    lista de textos curtos, texto tem limite) e a origem só com as chaves de campanha.
-- =====================================================================
drop policy if exists diario_ler on diario;
create policy diario_ler on diario for select using (eh_adm() or (eh_equipe() and (user_id = auth.uid() or acao = 'relato')));
drop policy if exists diario_servidor_ler on diario_servidor;
create policy diario_servidor_ler on diario_servidor for select using (eh_adm());

drop policy if exists modcontr_equipe on modelos_contrato;
drop policy if exists modcontr_ler on modelos_contrato;
create policy modcontr_ler on modelos_contrato for select using (eh_equipe());
drop policy if exists modcontr_criar on modelos_contrato;
create policy modcontr_criar on modelos_contrato for insert with check (eh_equipe() and (area_ok('agenda') or area_ok('operacoes')));
drop policy if exists modcontr_editar on modelos_contrato;
create policy modcontr_editar on modelos_contrato for update using (eh_equipe() and (area_ok('agenda') or area_ok('operacoes')))
  with check (eh_equipe() and (area_ok('agenda') or area_ok('operacoes')));

create or replace function enviar_candidatura(d jsonb, o jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare wa text; r jsonb; novo uuid; k text; lim int; v jsonb; limpo jsonb := '{}'; orig jsonb := '{}';
  -- campo: tamanho máximo (os mesmos maxlength de src/seja-parceira.html; as escolhas únicas guardam só o valor curto)
  textos constant jsonb := '{"nome_espaco": 160, "cidade_uf": 120, "instagram": 200, "tipo_outro": 160, "nome": 120, "funcao": 120,
    "whatsapp": 30, "email": 200, "capacidade": 10, "comunidade_tamanho": 300, "mensagem": 2000, "privacidade": 5, "tipo": 40, "modelo": 40,
    "publico": 40, "responsavel": 40, "frequencia": 40, "antecedencia": 40, "implantacao": 40}';
  listas constant text[] := array['recursos', 'equipe', 'dias_fortes', 'dias_interesse', 'comunidade', 'motivacao'];
  chaves_origem constant text[] := array['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'ref', 'canal', 'cidade', 'referrer'];
begin
  if d is null or jsonb_typeof(d) <> 'object' or pg_column_size(d) > 20000 then raise exception 'Formulário inválido.'; end if;
  for k, lim in select key, value::int from jsonb_each_text(textos) loop
    v := d -> k;
    if jsonb_typeof(v) in ('string', 'number') and btrim(v #>> '{}') <> '' then limpo := limpo || jsonb_build_object(k, left(btrim(v #>> '{}'), lim)); end if;
  end loop;
  foreach k in array listas loop
    if d ? k then
      v := d -> k;
      limpo := limpo || jsonb_build_object(k, coalesce((select jsonb_agg(left(e.x #>> '{}', 40) order by e.i)
        from jsonb_array_elements(case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end) with ordinality as e(x, i)
        where jsonb_typeof(e.x) = 'string' and e.i <= 12), '[]'::jsonb));
    end if;
  end loop;
  d := limpo;
  wa := regexp_replace(coalesce(d ->> 'whatsapp', ''), '\D', '', 'g');
  if coalesce(d ->> 'nome_espaco', '') = '' or coalesce(d ->> 'cidade_uf', '') = '' or coalesce(d ->> 'nome', '') = ''
     or length(wa) < 10 or coalesce(d ->> 'tipo', '') = '' or coalesce(d ->> 'modelo', '') = '' then
    raise exception 'Preencha nome do espaço, cidade, seu nome, WhatsApp com DDD, tipo de negócio e o modelo de parceria.';
  end if;
  if d ->> 'privacidade' is distinct from 'sim' then raise exception 'Para enviar, aceite o aviso de privacidade.'; end if;
  -- E-mail (01/12/2026): vai com a casa para o convite do portal; guardado em minúsculas e com formato conferido.
  if d ? 'email' then
    if (d ->> 'email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then raise exception 'Confira o e-mail.'; end if;
    d := jsonb_set(d, '{email}', to_jsonb(lower(d ->> 'email')));
  end if;
  if exists (select 1 from candidaturas_casas where regexp_replace(coalesce(dados ->> 'whatsapp', ''), '\D', '', 'g') = wa and criado_em > now() - interval '1 hour') then
    raise exception 'Recebemos uma inscrição com este WhatsApp há pouco. Se quiser corrigir algo, fale com a gente.';
  end if;
  if (select count(*) from candidaturas_casas where criado_em > now() - interval '1 day') >= 300 then
    raise exception 'Muitas inscrições hoje. Tente de novo amanhã.';
  end if;
  if o is not null and jsonb_typeof(o) = 'object' then
    foreach k in array chaves_origem loop
      if jsonb_typeof(o -> k) = 'string' and btrim(o ->> k) <> '' then orig := orig || jsonb_build_object(k, left(btrim(o ->> k), 80)); end if;
    end loop;
  end if;
  r := pontuar_candidatura(d);
  insert into candidaturas_casas (dados, origem, cidade, score, faixa, motivos, alertas)
  values (d, orig, left(split_part(d ->> 'cidade_uf', '/', 1), 120), (r ->> 'score')::int, r ->> 'faixa', r -> 'motivos', r -> 'alertas')
  returning id into novo;
  return jsonb_build_object('ok', true, 'id', novo);
end $$;
revoke all on function enviar_candidatura(jsonb, jsonb) from public;
grant execute on function enviar_candidatura(jsonb, jsonb) to anon, authenticated;

-- =====================================================================
-- v41: área do artista sem curadoria e sem aprovação (decisão da Marina com a Isa, 01/12/2026). Idempotente.
-- O artista que entra no portal já foi validado pela curadoria (feita fora do portal) e já aceitou a proposta.
-- 1. A ficha do artista muda a qualquer momento e nunca volta para fila de aprovação. Só "encerrada" trava. O status
--    antigo (rascunho, em_curadoria, aprovada…) fica guardado como histórico e o portal não usa mais; o artista continua
--    sem conseguir mudar o próprio status (nada de autoaprovação) e nenhuma coluna ou dado é apagado.
-- 2. Dados sensíveis da ficha (CPF/CNPJ, endereço, CEP, CPF e RG do representante, banco/Pix e os documentos de quem
--    viaja) ficam em artistas_sensiveis: leem só o próprio artista, a Agenda e a administração. A ficha
--    (inscricoes_artistas.dados), que toda a equipe lê (Operações, Agenda, Marketing), não guarda essas chaves.
-- 3. Acesso na Ingresse: o artista informa os e-mails na ficha (dados.ingresse_emails); a Agenda marca que liberou
--    (inscricoes_artistas.ingresse_acesso = {emails, em, por}); o artista lê o aviso. Testes: tests/artista-ficha.test.mjs.
-- =====================================================================
alter table inscricoes_artistas add column if not exists ingresse_acesso jsonb;

-- Chaves da ficha que só o artista, a Agenda e a administração leem (as mesmas de SENSIVEIS_ARTISTA em src/conta.js).
create or replace function chaves_sensiveis_artista() returns text[]
language sql immutable set search_path = public as $$
  select array['ct_documento', 'ct_endereco', 'ct_cep', 'repr_cpf', 'repr_rg', 'pg_titular', 'pg_banco', 'pg_agencia', 'pg_conta', 'pg_pix', 'viajantes_docs']
$$;
grant execute on function chaves_sensiveis_artista() to authenticated;

create table if not exists artistas_sensiveis (
  user_id uuid primary key default auth.uid() references perfis (id) on delete cascade,
  dados jsonb not null default '{}'::jsonb,
  atualizado_em timestamptz not null default now()
);
alter table artistas_sensiveis enable row level security;
drop policy if exists asens_ler on artistas_sensiveis;
create policy asens_ler on artistas_sensiveis for select using (user_id = auth.uid() or area_ok('agenda'));
drop policy if exists asens_criar on artistas_sensiveis;
create policy asens_criar on artistas_sensiveis for insert with check (user_id = auth.uid() and exists (select 1 from perfis where id = auth.uid() and tipo = 'artista'));
drop policy if exists asens_editar on artistas_sensiveis;
create policy asens_editar on artistas_sensiveis for update using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on artistas_sensiveis from anon;
grant select, insert, update on artistas_sensiveis to authenticated;

-- Guarda só as chaves conhecidas, como texto curto (e a lista de documentos de quem viaja), e trava a ficha encerrada.
create or replace function artistas_sensiveis_carimbo() returns trigger
language plpgsql security definer set search_path = public as $$
declare limpo jsonb := '{}'::jsonb; k text; v jsonb;
begin
  if tg_op = 'UPDATE' then new.user_id := old.user_id; end if;
  if exists (select 1 from inscricoes_artistas where user_id = new.user_id and status::text = 'encerrada') then
    raise exception 'Participação encerrada: a ficha não muda mais. Fale com a equipe do Tranquilo.';
  end if;
  foreach k in array chaves_sensiveis_artista() loop
    v := coalesce(new.dados, '{}'::jsonb) -> k;
    if v is null or jsonb_typeof(v) = 'null' then continue; end if;
    if k = 'viajantes_docs' then
      if jsonb_typeof(v) = 'array' then
        limpo := limpo || jsonb_build_object(k, coalesce((select jsonb_agg(jsonb_build_object('cpf', left(coalesce(e.x ->> 'cpf', ''), 40),
          'rg', left(coalesce(e.x ->> 'rg', ''), 40), 'nascimento', left(coalesce(e.x ->> 'nascimento', ''), 20)) order by e.i)
          from jsonb_array_elements(v) with ordinality as e(x, i) where jsonb_typeof(e.x) = 'object' and e.i <= 30), '[]'::jsonb));
      end if;
    elsif jsonb_typeof(v) in ('string', 'number') then
      limpo := limpo || jsonb_build_object(k, left(btrim(v #>> '{}'), 300));
    end if;
  end loop;
  new.dados := limpo; new.atualizado_em := now();
  return new;
end $$;
revoke all on function artistas_sensiveis_carimbo() from public, anon, authenticated;
drop trigger if exists trg_asens on artistas_sensiveis;
create trigger trg_asens before insert or update on artistas_sensiveis for each row execute function artistas_sensiveis_carimbo();
drop trigger if exists trg_auditoria on artistas_sensiveis;
create trigger trg_auditoria after insert or update or delete on artistas_sensiveis for each row execute function registrar_auditoria();

-- A ficha que toda a equipe lê nunca guarda as chaves sensíveis (roda depois de trg_inscricao e trg_inscricao_alinks).
create or replace function inscricao_sem_sensiveis() returns trigger
language plpgsql set search_path = public as $$
begin
  new.dados := coalesce(new.dados, '{}'::jsonb) - chaves_sensiveis_artista();
  return new;
end $$;
revoke all on function inscricao_sem_sensiveis() from public, anon, authenticated;
drop trigger if exists trg_inscricao_asens on inscricoes_artistas;
create trigger trg_inscricao_asens before insert or update on inscricoes_artistas for each row execute function inscricao_sem_sensiveis();

-- antes_inscricao (última versão, v41): igual à v35, mas a ficha enviada não trava mais (só a encerrada) e a Agenda
-- marca o acesso na Ingresse.
create or replace function antes_inscricao() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' and new.dados is distinct from old.dados and proposta_aplicando('artista', old.user_id, old.dados, new.dados) then
    new.user_id := old.user_id; new.status := old.status; new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    new.ingresse_acesso := old.ingresse_acesso;
    r := pre_curadoria(new.dados);
    new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    return new;
  end if;
  if eh_equipe() and tg_op = 'UPDATE' and new.user_id <> auth.uid() then
    if (new.status is distinct from old.status or new.parecer is distinct from old.parecer) and not area_ok('agenda') then
      raise exception 'Mudar a situação do artista (encerrar ou reativar) e escrever a mensagem para ele é da área de Agenda (ou da administração).' using errcode = '42501';
    end if;
    if new.ingresse_acesso is distinct from old.ingresse_acesso then
      if not area_ok('agenda') then
        raise exception 'Dar acesso na Ingresse é da área de Agenda (ou da administração).' using errcode = '42501';
      end if;
      if new.ingresse_acesso is not null then
        if jsonb_typeof(new.ingresse_acesso -> 'emails') is distinct from 'array' then raise exception 'Informe os e-mails liberados na Ingresse.'; end if;
        new.ingresse_acesso := jsonb_build_object('emails', (select coalesce(jsonb_agg(lower(left(btrim(e #>> '{}'), 200))), '[]'::jsonb)
            from jsonb_array_elements(new.ingresse_acesso -> 'emails') with ordinality as x(e, i) where jsonb_typeof(e) = 'string' and i <= 20),
          'em', now(), 'por', auth.uid());
      end if;
    end if;
    new.user_id := old.user_id; new.criado_em := old.criado_em; new.enviado_em := old.enviado_em;
    if eh_adm() and new.dados is distinct from old.dados then
      r := pre_curadoria(new.dados);
      new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa'; new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
    else
      new.dados := old.dados;
      new.score := old.score; new.faixa := old.faixa; new.score_detalhe := old.score_detalhe; new.alertas := old.alertas;
    end if;
    if new.status is distinct from old.status then new.avaliado_por := auth.uid(); new.avaliado_em := now();
    else new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    -- v41: sem fila de aprovação. A ficha muda a qualquer momento; só a participação encerrada trava.
    if old.status::text = 'encerrada' and new.dados is distinct from old.dados then
      raise exception 'Participação encerrada: a ficha não muda mais. Fale com a equipe do Tranquilo.';
    end if;
    if new.user_id is distinct from old.user_id then raise exception 'A ficha não muda de dono.' using errcode = '42501'; end if;
    new.parecer := old.parecer; new.nota_interna := old.nota_interna;
    new.avaliado_por := old.avaliado_por; new.avaliado_em := old.avaliado_em;
    new.criado_em := old.criado_em; new.enviado_em := old.enviado_em; new.ingresse_acesso := old.ingresse_acesso;
    -- O artista nunca muda o próprio status (nem volta para a fila): só rascunho → em_curadoria, como antes.
    if old.status::text not in ('rascunho', 'ajustes') or new.status::text not in ('rascunho', 'em_curadoria') then new.status := old.status; end if;
  else
    new.parecer := null; new.nota_interna := null; new.avaliado_por := null; new.avaliado_em := null;
    new.criado_em := now(); new.enviado_em := null; new.ingresse_acesso := null;
    if new.status::text not in ('rascunho', 'em_curadoria') then new.status := 'rascunho'; end if;
  end if;
  r := pre_curadoria(new.dados);
  new.score := (r ->> 'score')::int; new.faixa := r ->> 'faixa';
  new.score_detalhe := r -> 'detalhe'; new.alertas := r -> 'alertas';
  if new.status::text = 'em_curadoria' and (tg_op = 'INSERT' or old.status::text <> 'em_curadoria') then new.enviado_em := now(); end if;
  return new;
end $$;

-- v41 aplicado sozinho pelo workflow "Aplicar schema" a cada mudança deste arquivo na main (testes → homolog → produção).

-- =====================================================================
-- v42: conta de empresário (Isa e Marina, 07/12/2026). Idempotente.
-- · A Agenda (ou a adm) convida o empresário por e-mail e liga a ele um ou vários artistas. O vínculo é pelo e-mail,
--   então pode ser feito antes de o empresário criar a conta. Só a Agenda e a adm ligam e desligam: o artista vê quem
--   é o empresário dele, mas não o remove (decisão da Isa).
-- · O empresário vê e edita, de cada artista dele, o mesmo que o artista: ficha (inclusive dados de contrato e banco),
--   disponibilidade, passos de cada data, contratos com valores e materiais. Não vê nada de outros artistas.
-- · Artista sem e-mail próprio (a Isa fala com o empresário): a Agenda cria a conta do artista sem login, ligada ao
--   empresário. Ninguém entra nessa conta; o empresário cuida dela.
-- · Assinatura do contrato: quem tem login próprio assina o próprio contrato; o empresário assina pelo artista sem
--   e-mail. Se a Isa decidir que o empresário assina por todos, a adm grava config_interna empresario_assina = 'todos'.
--   O contrato guarda quem assinou (assinado_por).
-- O tipo novo é comparado como texto (tipo::text = 'empresario'): o valor novo do enum não pode ser usado na mesma
-- transação em que é criado.
-- =====================================================================
alter type tipo_perfil add value if not exists 'empresario';

create table if not exists empresario_artistas (
  empresario_email text not null check (empresario_email = lower(btrim(empresario_email)) and empresario_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  artista uuid not null references perfis (id) on delete cascade,
  criado_por uuid references perfis (id) on delete set null default auth.uid(),
  criado_em timestamptz not null default now(),
  primary key (empresario_email, artista)
);
alter table empresario_artistas enable row level security;
revoke all on empresario_artistas from anon;
grant select, insert, delete on empresario_artistas to authenticated;

-- Artistas que a conta logada representa (vazio para quem não é empresário com e-mail confirmado).
create or replace function meus_representados() returns setof uuid
language sql stable security definer set search_path = public as $$
  select ea.artista from empresario_artistas ea
  join perfis p on p.id = auth.uid() and p.tipo::text = 'empresario' and lower(p.email) = ea.empresario_email
  join auth.users u on u.id = p.id and u.email_confirmed_at is not null
$$;
-- A própria conta ou um artista que ela representa.
create or replace function represento(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select uid is not null and (uid = auth.uid() or exists (select 1 from meus_representados() r where r = uid))
$$;
-- Idem, só quando a conta alvo é de artista (para criar ficha, disponibilidade etc. em nome dele).
create or replace function represento_artista(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select represento(uid) and exists (select 1 from perfis where id = uid and tipo = 'artista')
$$;
revoke all on function meus_representados(), represento(uuid), represento_artista(uuid) from public, anon;
grant execute on function meus_representados(), represento(uuid), represento_artista(uuid) to authenticated;

drop policy if exists ea_ler on empresario_artistas;
create policy ea_ler on empresario_artistas for select using (
  area_ok('agenda') or artista = auth.uid() or artista in (select meus_representados()));
drop policy if exists ea_criar on empresario_artistas;
create policy ea_criar on empresario_artistas for insert with check (
  area_ok('agenda') and criado_por = auth.uid() and exists (select 1 from perfis p where p.id = artista and p.tipo = 'artista'));
drop policy if exists ea_apagar on empresario_artistas;
create policy ea_apagar on empresario_artistas for delete using (area_ok('agenda'));
drop trigger if exists trg_auditoria on empresario_artistas;
create trigger trg_auditoria after insert or update or delete on empresario_artistas for each row execute function registrar_auditoria();

-- Quem é o empresário (nome e e-mail) de um artista: para a tela do artista e da Agenda.
create or replace function empresarios_do_artista(uid uuid) returns table (email text, nome text, tem_conta boolean)
language sql stable security definer set search_path = public as $$
  select ea.empresario_email, coalesce(nullif(p.nome, ''), c.nome, ''), p.id is not null
  from empresario_artistas ea
  left join perfis p on lower(p.email) = ea.empresario_email and p.tipo::text = 'empresario'
  left join convites c on c.email = ea.empresario_email
  where ea.artista = uid and (represento(uid) or area_ok('agenda'))
$$;
-- Os artistas do empresário logado, com o código do pacote de métricas de cada um (para a agenda do Notion).
create or replace function meus_artistas() returns table (id uuid, nome text, vinculo_nome text, codigo_acesso text, sem_email boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.nome, p.vinculo_nome, p.codigo_acesso, p.email like '%@sem-email.tranquilo.invalid'
  from perfis p where p.id in (select meus_representados()) order by lower(coalesce(nullif(p.vinculo_nome, ''), p.nome))
$$;
revoke all on function empresarios_do_artista(uuid), meus_artistas() from public, anon;
grant execute on function empresarios_do_artista(uuid), meus_artistas() to authenticated;

-- Convite de empresário: só a Agenda e a adm. O convite só vale com a caixa de e-mail provada (como o da equipe).
drop policy if exists conv_criar on convites;
create policy conv_criar on convites for insert with check (
  criado_por = auth.uid() and (eh_adm() or (eh_equipe() and (tipo in ('artista', 'casa') or (tipo::text = 'empresario' and area_ok('agenda')))
    and not exists (select 1 from perfis p where p.email = convites.email and p.tipo in ('equipe', 'adm'))))
);
drop policy if exists conv_editar on convites;
create policy conv_editar on convites for update
  using (eh_adm() or (eh_equipe() and (tipo in ('artista', 'casa') or (tipo::text = 'empresario' and area_ok('agenda'))) and aceito_em is null))
  with check (eh_adm() or (eh_equipe() and (tipo in ('artista', 'casa') or (tipo::text = 'empresario' and area_ok('agenda'))) and aceito_em is null
    and not exists (select 1 from perfis p where p.email = convites.email and p.tipo in ('equipe', 'adm'))));
drop policy if exists conv_apagar on convites;
create policy conv_apagar on convites for delete using (eh_adm() or (eh_equipe() and (tipo in ('artista', 'casa') or (tipo::text = 'empresario' and area_ok('agenda'))) and aceito_em is null));

create or replace function aplicar_convite_interno(uid uuid, mail text, caixa_provada boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare c convites; atual perfis; do_adm boolean;
begin
  select * into c from convites where email = lower(mail) and aceito_em is null;
  if not found then return false; end if;
  -- v42: o convite de empresário dá acesso a dados de outras contas: só vale com a caixa de e-mail provada.
  if (c.tipo in ('equipe', 'adm') or c.tipo::text = 'empresario') and not caixa_provada then return false; end if;  -- convite continua pendente
  select * into atual from perfis where id = uid;
  do_adm := exists (select 1 from perfis where id = c.criado_por and tipo = 'adm');
  -- Convite de artista ou casa nunca rebaixa conta da equipe ou da administração (nem convite feito pela própria adm).
  if atual.tipo in ('equipe', 'adm') and c.tipo not in ('equipe', 'adm') then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  if not do_adm and (atual.tipo in ('equipe', 'adm') or atual.codigo_acesso is not null
      or (atual.tipo is distinct from c.tipo and (exists (select 1 from inscricoes_artistas where user_id = uid)
                                                  or exists (select 1 from cadastros_casas where user_id = uid)))) then
    update convites set aceito_em = now() where email = c.email;
    return false;
  end if;
  update perfis p set
    tipo = c.tipo,
    nome = case when coalesce(p.nome, '') = '' then c.nome else p.nome end,
    whatsapp = coalesce(p.whatsapp, c.whatsapp),
    codigo_acesso = case when c.tipo in ('equipe', 'adm') or c.tipo::text = 'empresario' then null else coalesce(c.codigo_acesso, p.codigo_acesso) end,
    vinculo_nome = case when c.tipo in ('equipe', 'adm') or c.tipo::text = 'empresario' then null else coalesce(c.vinculo_nome, p.vinculo_nome) end,
    funcoes = case when c.tipo = 'casa' then c.funcoes else null end
  where p.id = uid;
  update convites set aceito_em = now() where email = c.email;
  return true;
end $$;
revoke all on function aplicar_convite_interno(uuid, text, boolean) from public, anon, authenticated;

-- Artista sem e-mail próprio: a Agenda cria a conta (sem login possível) já ligada ao empresário.
create or replace function criar_artista_sem_email(nome_ text, empresario text, vinculo text default null, codigo text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare novo uuid := gen_random_uuid(); mail text;
begin
  if not area_ok('agenda') then raise exception 'Criar artista para um empresário é da área de Agenda (ou da administração).' using errcode = '42501'; end if;
  nome_ := btrim(regexp_replace(coalesce(nome_, ''), '\s+', ' ', 'g'));
  if length(nome_) < 2 or length(nome_) > 120 then raise exception 'Escreva o nome do artista.'; end if;
  empresario := lower(btrim(coalesce(empresario, '')));
  if empresario !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail do empresário inválido.'; end if;
  if exists (select 1 from perfis p where lower(p.email) = empresario and p.tipo::text <> 'empresario') then
    raise exception 'Este e-mail já é de outra conta da rede (não de empresário).';
  end if;
  if codigo is not null and codigo !~ '^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$' then raise exception 'Código de acesso inválido.'; end if;
  mail := 'artista-' || replace(novo::text, '-', '') || '@sem-email.tranquilo.invalid';
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'instance_id') then
    execute 'insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
        created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
      values ($1, ''00000000-0000-0000-0000-000000000000'', ''authenticated'', ''authenticated'', $2, '''', now(),
        ''{"provider":"email","providers":["email"]}''::jsonb, $3, now(), now(), '''', '''', '''', '''')'
      using novo, mail, jsonb_build_object('tipo', 'artista', 'nome', nome_, 'sem_email', true);
  else
    insert into auth.users (id, email, raw_user_meta_data, encrypted_password, email_confirmed_at)
    values (novo, mail, jsonb_build_object('tipo', 'artista', 'nome', nome_, 'sem_email', true), '', now());
  end if;
  update perfis set tipo = 'artista', nome = nome_, vinculo_nome = coalesce(nullif(btrim(vinculo), ''), nome_), codigo_acesso = codigo where id = novo;
  insert into empresario_artistas (empresario_email, artista, criado_por) values (empresario, novo, auth.uid());
  return novo;
end $$;
revoke all on function criar_artista_sem_email(text, text, text, text) from public, anon;
grant execute on function criar_artista_sem_email(text, text, text, text) to authenticated;

-- O empresário lê e edita o que é do artista que ele representa (mesmas regras do artista).
drop policy if exists perfil_ler on perfis;
create policy perfil_ler on perfis for select using (id = auth.uid() or eh_equipe() or id in (select meus_representados()));
drop policy if exists perfil_editar on perfis;
create policy perfil_editar on perfis for update using (represento(id) or eh_adm());
drop policy if exists insc_ler on inscricoes_artistas;
create policy insc_ler on inscricoes_artistas for select using (represento(user_id) or eh_equipe());
drop policy if exists insc_criar on inscricoes_artistas;
create policy insc_criar on inscricoes_artistas for insert with check (represento_artista(user_id));
drop policy if exists insc_editar on inscricoes_artistas;
create policy insc_editar on inscricoes_artistas for update using (represento(user_id) or eh_equipe());
drop policy if exists chk_ler on checklist;
create policy chk_ler on checklist for select using (represento(user_id) or eh_equipe());
drop policy if exists chk_gravar on checklist;
create policy chk_gravar on checklist for insert with check (represento(user_id));
drop policy if exists chk_editar on checklist;
create policy chk_editar on checklist for update using (represento(user_id)) with check (represento(user_id));
drop policy if exists chk_apagar on checklist;
create policy chk_apagar on checklist for delete using (represento(user_id));
drop policy if exists documentos_ler on documentos;
create policy documentos_ler on documentos for select using (represento(user_id) or user_id is null or eh_equipe());
drop policy if exists contratos_ler on contratos;
create policy contratos_ler on contratos for select using (represento(user_id) or eh_equipe());
drop policy if exists dispa_ler on disponibilidade_artista;
create policy dispa_ler on disponibilidade_artista for select using (eh_equipe() or represento(user_id));
drop policy if exists dispa_gravar on disponibilidade_artista;
create policy dispa_gravar on disponibilidade_artista for insert with check (represento_artista(user_id) and dia >= current_date - 1);
drop policy if exists dispa_editar on disponibilidade_artista;
create policy dispa_editar on disponibilidade_artista for update using (represento(user_id)) with check (represento(user_id) and dia >= current_date - 1);
drop policy if exists dispa_apagar on disponibilidade_artista;
create policy dispa_apagar on disponibilidade_artista for delete using (represento(user_id));
drop policy if exists dsem_ler on disponibilidade_semanal;
create policy dsem_ler on disponibilidade_semanal for select using (
  eh_equipe() or represento(user_id) or (casa_ref is not null and lower(casa_ref) = lower(minha_casa_ref())));
drop policy if exists dsem_gravar on disponibilidade_semanal;
create policy dsem_gravar on disponibilidade_semanal for insert with check (
  (casa_ref is not null and sou_dono_da_casa(casa_ref)) or (casa_ref is null and represento_artista(user_id)));
drop policy if exists dsem_editar on disponibilidade_semanal;
create policy dsem_editar on disponibilidade_semanal for update
  using ((casa_ref is not null and sou_dono_da_casa(casa_ref)) or (casa_ref is null and represento(user_id)))
  with check ((casa_ref is not null and sou_dono_da_casa(casa_ref)) or (casa_ref is null and represento(user_id)));
drop policy if exists dsem_apagar on disponibilidade_semanal;
create policy dsem_apagar on disponibilidade_semanal for delete using ((casa_ref is null and represento(user_id)) or (casa_ref is not null and sou_dono_da_casa(casa_ref)));
drop policy if exists prop_ler on propostas_atualizacao;
create policy prop_ler on propostas_atualizacao for select using (pode_propor(alvo_tipo) or represento(alvo_user));
drop policy if exists asens_ler on artistas_sensiveis;
create policy asens_ler on artistas_sensiveis for select using (represento(user_id) or area_ok('agenda'));
drop policy if exists asens_criar on artistas_sensiveis;
create policy asens_criar on artistas_sensiveis for insert with check (represento_artista(user_id));
drop policy if exists asens_editar on artistas_sensiveis;
create policy asens_editar on artistas_sensiveis for update using (represento(user_id)) with check (represento(user_id));
drop policy if exists dp_ler on datas_portal;
create policy dp_ler on datas_portal for select using (
  eh_equipe()
  or exists (select 1 from cadastros_casas c where c.id = casa_id and c.user_id = auth.uid())
  or exists (select 1 from jsonb_array_elements(artistas) a where a ->> 'user_id' = auth.uid()::text)
  or exists (select 1 from jsonb_array_elements(artistas) a join meus_representados() r on a ->> 'user_id' = r::text)
  or data_da_minha_casa(casa_id, casa_nome)
);

-- Contratos: o empresário preenche os dados e lê até o fim pelo artista; assina conforme a regra do topo desta seção.
alter table contratos add column if not exists assinado_por uuid references perfis (id) on delete set null;
create or replace function posso_assinar_por(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select uid = auth.uid() or (represento(uid) and (
    exists (select 1 from perfis p where p.id = uid and p.email like '%@sem-email.tranquilo.invalid')
    or exists (select 1 from config_interna where nome = 'empresario_assina' and valor = 'todos')))
$$;
revoke all on function posso_assinar_por(uuid) from public, anon;
grant execute on function posso_assinar_por(uuid) to authenticated;

create or replace function contrato_salvar_dados(cid uuid, d jsonb) returns void language plpgsql security definer set search_path = public as $$
declare k record; c contratos;
begin
  select * into c from contratos where id = cid and represento(user_id) and status = 'enviado' and conferido_em is null;
  if not found then raise exception 'Contrato não encontrado, já assinado ou já conferido pela equipe.'; end if;
  if jsonb_typeof(d) <> 'object' then raise exception 'Dados inválidos.'; end if;
  for k in select * from jsonb_each(d) loop
    if not exists (select 1 from jsonb_array_elements(c.campos) x where x->>'chave' = k.key) then raise exception 'Campo % não existe neste contrato.', k.key; end if;
    if jsonb_typeof(k.value) <> 'string' or length(k.value #>> '{}') > 300 or (k.value #>> '{}') ~ '[{}]{2}' then raise exception 'Valor inválido em %.', k.key; end if;
  end loop;
  update contratos set dados = d, lido_fim_em = null where id = cid;   -- mudou o texto: precisa ler de novo até o fim
end $$;
create or replace function contrato_li_ate_o_fim(cid uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  update contratos set lido_fim_em = coalesce(lido_fim_em, now()) where id = cid and represento(user_id) and status = 'enviado';
end $$;
create or replace function assinar_contrato(cid uuid, nome text, h text) returns contratos language plpgsql security definer set search_path = public as $$
declare c contratos; t text; hd json; falta text;
begin
  select * into c from contratos where id = cid and represento(user_id) and status = 'enviado' for update;
  if not found then raise exception 'Contrato não encontrado ou já assinado.'; end if;
  if not posso_assinar_por(c.user_id) then raise exception 'Este contrato é assinado pelo próprio artista, na conta dele.' using errcode = '42501'; end if;
  select string_agg(x->>'rotulo', ', ') into falta from jsonb_array_elements(c.campos) x where coalesce(btrim(c.dados->>(x->>'chave')), '') = '';
  if falta is not null then raise exception 'Faltam dados — preencha antes de assinar: %.', falta; end if;
  if c.lido_fim_em is null then raise exception 'Leia o contrato até o fim antes de assinar.'; end if;
  nome := btrim(regexp_replace(coalesce(nome, ''), '\s+', ' ', 'g'));
  if length(nome) < 5 or nome !~ '\s' then raise exception 'Digite o seu nome completo para assinar (é a sua assinatura).'; end if;
  t := contrato_texto(c.texto, c.campos, c.dados);
  if encode(sha256(convert_to(t, 'UTF8')), 'hex') <> lower(coalesce(h, '')) then raise exception 'O contrato mudou enquanto você lia. Recarregue a página e leia de novo.'; end if;
  begin hd := current_setting('request.headers', true)::json; exception when others then hd := null; end;
  update contratos set status = 'assinado', texto_final = t, hash = lower(h), assinado_nome = left(nome, 160), assinado_em = now(), assinado_por = auth.uid(),
    ip = left(btrim(coalesce(hd->>'x-forwarded-for', hd->>'x-real-ip', '')), 300), navegador = left(hd->>'user-agent', 300)
  where id = cid returning * into c;
  return c;
end $$;
revoke all on function assinar_contrato(uuid, text, text) from public, anon;
grant execute on function assinar_contrato(uuid, text, text) to authenticated;

-- Pasta de materiais: o empresário envia, lê e apaga na pasta do artista dele (<user_id do artista>/...).
-- Só roda onde existe o storage do Supabase; se a conta do banco não puder mexer nas políticas do storage, segue sem
-- (e o aviso diz para rodar supabase/armazenamento.sql no SQL Editor).
do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists materiais_enviar on storage.objects';
    execute 'create policy materiais_enviar on storage.objects for insert to authenticated with check (bucket_id = ''materiais'' and (storage.foldername(name))[1] in (select auth.uid()::text union all select r::text from public.meus_representados() r))';
    execute 'drop policy if exists materiais_ler on storage.objects';
    execute 'create policy materiais_ler on storage.objects for select to authenticated using (bucket_id = ''materiais'' and ((storage.foldername(name))[1] in (select auth.uid()::text union all select r::text from public.meus_representados() r) or public.eh_equipe()))';
    execute 'drop policy if exists materiais_apagar on storage.objects';
    execute 'create policy materiais_apagar on storage.objects for delete to authenticated using (bucket_id = ''materiais'' and (storage.foldername(name))[1] in (select auth.uid()::text union all select r::text from public.meus_representados() r))';
  end if;
exception when others then raise notice 'Storage sem permissão para as políticas do empresário: rode supabase/armazenamento.sql no SQL Editor (%).', sqlerrm;
end $$;

-- =====================================================================
-- v43: "Seja artista de abertura" (pedido da Marina e do Bruno, 10/12/2026). Mesma ideia do "Seja uma casa parceira" (v38–v40):
-- formulário público, sem login, nota A/B/C (a mesma régua de src/candidatura-artista.js) que só ORDENA a fila. Quem não tem
-- conta só ENVIA (enviar_candidatura_artista); trabalhar a fila é da Agenda (Isa) e da adm; Marketing (Bruno) acompanha. Idempotente.
-- =====================================================================
create table if not exists candidaturas_artistas (
  id uuid primary key default gen_random_uuid(),
  criado_em timestamptz not null default now(),
  dados jsonb not null check (jsonb_typeof(dados) = 'object' and pg_column_size(dados) < 20000),
  origem jsonb not null default '{}' check (jsonb_typeof(origem) = 'object' and pg_column_size(origem) < 2000),
  cidade text,
  score int not null default 0,
  faixa text not null default 'C' check (faixa in ('A', 'B', 'C')),
  motivos jsonb not null default '[]',
  alertas jsonb not null default '[]',
  status text not null default 'nova' check (status in ('nova', 'chamar', 'talvez', 'nao_agora', 'convidada')),
  nota text check (nota is null or length(nota) <= 2000),
  atualizado_por uuid references perfis (id) on delete set null,
  atualizado_em timestamptz,
  notion_page text,
  notion_em timestamptz,
  parecer_ia text check (parecer_ia is null or length(parecer_ia) <= 3000)
);
create index if not exists cand_art_fila on candidaturas_artistas (status, faixa, score desc);
alter table candidaturas_artistas enable row level security;
revoke all on candidaturas_artistas from anon, authenticated;
grant select, update on candidaturas_artistas to authenticated;
drop policy if exists candart_ler on candidaturas_artistas;
create policy candart_ler on candidaturas_artistas for select using (tem_area('agenda') or tem_area('marketing'));
drop policy if exists candart_trabalhar on candidaturas_artistas;
create policy candart_trabalhar on candidaturas_artistas for update using (tem_area('agenda')) with check (tem_area('agenda'));
drop trigger if exists trg_auditoria on candidaturas_artistas;
create trigger trg_auditoria after insert or update or delete on candidaturas_artistas for each row execute function registrar_auditoria();
-- Só status e nota mudam depois de enviada; link do Notion e parecer da IA só o processo do servidor grava.
drop trigger if exists trg_proteger_candidatura on candidaturas_artistas;
create trigger trg_proteger_candidatura before update on candidaturas_artistas for each row execute function proteger_candidatura();

-- Régua v1 (espelho de src/candidatura-artista.js: mudar nos dois). Sem link para ouvir → C; soma até 100; A ≥ 60, B ≥ 40.
create or replace function pontuar_candidatura_artista(d jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare p int := 0; m jsonb := '[]'; a jsonb := '[]'; n int; cid text; rede boolean;
  cids jsonb := coalesce(d -> 'cidades', '[]'); datas jsonb := coalesce(d -> 'datas', '[]');
  tem_v boolean := btrim(coalesce(d ->> 'video', '')) <> ''; tem_s boolean := btrim(coalesce(d ->> 'spotify', '')) <> '';
  tem_i boolean := btrim(coalesce(d ->> 'instagram', '')) <> '';
begin
  if jsonb_typeof(cids) <> 'array' then cids := '[]'; end if; if jsonb_typeof(datas) <> 'array' then datas := '[]'; end if;
  if not (tem_v or tem_s or tem_i) then a := a || to_jsonb('Não mandou nenhum link para ouvir (vídeo, Spotify ou Instagram).'::text); end if;
  if tem_v then p := p + 25; m := m || to_jsonb('+25 vídeo ao vivo'::text); end if;
  if tem_s then p := p + 10; m := m || to_jsonb('+10 Spotify'::text); end if;
  if tem_i then p := p + 5; m := m || to_jsonb('+5 Instagram'::text); end if;
  n := case d ->> 'abertura' when 'varias' then 15 when 'algumas' then 10 when 'nao' then 3 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' já abriu shows'); end if;
  n := case d ->> 'publico' when '150-500' then 15 when '500+' then 15 when '50-150' then 12 when 'ate50' then 5 when 'comecando' then 2 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' público dos shows'); end if;
  cid := unaccent_simples(split_part(coalesce(d ->> 'cidade_uf', ''), '/', 1));
  rede := cid <> '' and exists (select 1 from unnest(array['são paulo','belo horizonte','rio de janeiro','brasília','curitiba','florianópolis','porto alegre',
    'campinas','santos','santo andré','sorocaba','itajaí','salvador','recife']) c where unaccent_simples(c) = cid);
  if rede then p := p + 10; m := m || to_jsonb('+10 mora numa cidade da rede'::text); end if;
  if exists (select 1 from jsonb_array_elements_text(cids) x where x <> 'outra') then p := p + 10; m := m || to_jsonb('+10 pode tocar em cidades da rede'::text); end if;
  if jsonb_array_length(datas) > 0 then p := p + 10; m := m || to_jsonb('+10 quer abrir uma das próximas datas'::text); end if;
  n := case d ->> 'formacao' when 'solo' then 8 when 'duo' then 8 when 'trio' then 5 when 'banda' then 2 else 0 end;
  if n > 0 then p := p + n; m := m || to_jsonb('+' || n || ' formação'); end if;
  p := least(100, p);
  return jsonb_build_object('score', p, 'faixa', case when jsonb_array_length(a) > 0 then 'C' when p >= 60 then 'A' when p >= 40 then 'B' else 'C' end,
    'motivos', m, 'alertas', a, 'rede', rede);
end $$;

-- Envio público (sem conta): grava só os campos do formulário (com tamanho), limita abuso (mesmo WhatsApp: 1 por hora;
-- total: 300 por dia) e devolve só um "recebido".
create or replace function enviar_candidatura_artista(d jsonb, o jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare wa text; r jsonb; novo uuid; k text; lim int; v jsonb; limpo jsonb := '{}'; orig jsonb := '{}';
  textos constant jsonb := '{"nome_artistico": 120, "cidade_uf": 120, "generos": 200, "instagram": 200, "spotify": 300, "video": 300,
    "nome": 120, "whatsapp": 30, "email": 200, "mensagem": 2000, "privacidade": 5, "formacao": 40, "abertura": 40, "publico": 40, "quem": 40}';
  listas constant text[] := array['cidades', 'dias', 'datas'];
  chaves_origem constant text[] := array['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'ref', 'canal', 'cidade', 'referrer'];
begin
  if d is null or jsonb_typeof(d) <> 'object' or pg_column_size(d) > 20000 then raise exception 'Formulário inválido.'; end if;
  for k, lim in select key, value::int from jsonb_each_text(textos) loop
    v := d -> k;
    if jsonb_typeof(v) in ('string', 'number') and btrim(v #>> '{}') <> '' then limpo := limpo || jsonb_build_object(k, left(btrim(v #>> '{}'), lim)); end if;
  end loop;
  foreach k in array listas loop
    if d ? k then
      v := d -> k;
      limpo := limpo || jsonb_build_object(k, coalesce((select jsonb_agg(left(e.x #>> '{}', 60) order by e.i)
        from jsonb_array_elements(case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end) with ordinality as e(x, i)
        where jsonb_typeof(e.x) = 'string' and e.i <= 16), '[]'::jsonb));
    end if;
  end loop;
  d := limpo;
  wa := regexp_replace(coalesce(d ->> 'whatsapp', ''), '\D', '', 'g');
  if coalesce(d ->> 'nome_artistico', '') = '' or coalesce(d ->> 'cidade_uf', '') = '' or coalesce(d ->> 'nome', '') = '' or length(wa) < 10 then
    raise exception 'Preencha nome artístico, cidade, seu nome e WhatsApp com DDD.';
  end if;
  if coalesce(d ->> 'video', '') = '' and coalesce(d ->> 'spotify', '') = '' and coalesce(d ->> 'instagram', '') = '' then
    raise exception 'Mande pelo menos um link para a gente ouvir (vídeo, Spotify ou Instagram).';
  end if;
  if d ->> 'privacidade' is distinct from 'sim' then raise exception 'Para enviar, aceite o aviso de privacidade.'; end if;
  if d ? 'email' then
    if (d ->> 'email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then raise exception 'Confira o e-mail.'; end if;
    d := jsonb_set(d, '{email}', to_jsonb(lower(d ->> 'email')));
  end if;
  if exists (select 1 from candidaturas_artistas where regexp_replace(coalesce(dados ->> 'whatsapp', ''), '\D', '', 'g') = wa and criado_em > now() - interval '1 hour') then
    raise exception 'Recebemos uma inscrição com este WhatsApp há pouco. Se quiser corrigir algo, fale com a gente.';
  end if;
  if (select count(*) from candidaturas_artistas where criado_em > now() - interval '1 day') >= 300 then
    raise exception 'Muitas inscrições hoje. Tente de novo amanhã.';
  end if;
  if o is not null and jsonb_typeof(o) = 'object' then
    foreach k in array chaves_origem loop
      if jsonb_typeof(o -> k) = 'string' and btrim(o ->> k) <> '' then orig := orig || jsonb_build_object(k, left(btrim(o ->> k), 80)); end if;
    end loop;
  end if;
  r := pontuar_candidatura_artista(d);
  insert into candidaturas_artistas (dados, origem, cidade, score, faixa, motivos, alertas)
  values (d, orig, left(split_part(d ->> 'cidade_uf', '/', 1), 120), (r ->> 'score')::int, r ->> 'faixa', r -> 'motivos', r -> 'alertas')
  returning id into novo;
  return jsonb_build_object('ok', true, 'id', novo);
end $$;
revoke all on function enviar_candidatura_artista(jsonb, jsonb) from public;
grant execute on function enviar_candidatura_artista(jsonb, jsonb) to anon, authenticated;
revoke all on function pontuar_candidatura_artista(jsonb) from public, anon;
grant execute on function pontuar_candidatura_artista(jsonb) to authenticated;

-- ============================================================================================================
-- v44 (10/12/2026, Isa: artistas não conseguiam enviar rider e fotos em produção, "o servidor recusou").
-- Causa: a pasta privada "materiais" do armazenamento só existia em homolog (supabase/armazenamento.sql era rodado
-- à mão). Agora o próprio schema cria a pasta, com o mesmo limite (25 MB) e os mesmos tipos aceitos, mais HEIC
-- (foto de iPhone). As políticas já estavam no banco (v42).
-- ============================================================================================================
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('materiais', 'materiais', false, 26214400, array['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif',
      'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/zip','text/plain','audio/mpeg'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  end if;
exception when others then raise notice 'Sem permissão para criar a pasta materiais: rode supabase/armazenamento.sql no SQL Editor (%).', sqlerrm;
end $$;

-- v44 (10/12/2026, Isa): "normalmente o contrato é feito pelo CNPJ do empresário ou do artista com o empresário como
-- representante legal. Então na maioria das vezes, é o empresário que assina." Padrão: o empresário assina pelos
-- artistas dele (o artista com login próprio continua podendo assinar). Para voltar à regra antiga, a adm grava valor = 'artista'.
insert into config_interna (nome, valor) values ('empresario_assina', 'todos') on conflict (nome) do nothing;

-- ============================================================================================================
-- v45 (17/12/2026, Isa): reembolsos da turnê (alimentação, Uber...). "Os artistas estão me enviando pelo WhatsApp os
-- reembolsos e eu encaminho pro Gui. Horrível fazer assim. Um espaço pra upload no novo portal deve resolver."
-- O artista (ou o empresário por ele) lança: dia, tipo, valor, show e o comprovante (arquivo na pasta privada "materiais",
-- em <conta>/reembolso/...). Agenda e Operações veem tudo; Operações (Gui) e a administração aprovam, recusam (com motivo)
-- e marcam como pago. Enviado ainda não aprovado pode ser apagado por quem enviou. Idempotente.
-- ============================================================================================================
create table if not exists reembolsos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references perfis (id) on delete cascade,
  enviado_por uuid default auth.uid(),
  dia date not null,
  tipo text not null check (tipo in ('alimentacao', 'transporte', 'hospedagem', 'outro')),
  valor numeric(10, 2) not null check (valor > 0 and valor < 100000),
  evento text check (evento is null or length(evento) <= 200),
  descricao text check (descricao is null or length(descricao) <= 500),
  arquivo text check (arquivo is null or length(arquivo) <= 400),
  status text not null default 'enviado' check (status in ('enviado', 'aprovado', 'recusado', 'pago')),
  motivo text check (motivo is null or length(motivo) <= 500),
  decidido_por uuid,
  decidido_em timestamptz,
  pago_em timestamptz,
  criado_em timestamptz not null default now()
);
create index if not exists reembolsos_user_idx on reembolsos (user_id, criado_em desc);
create index if not exists reembolsos_status_idx on reembolsos (status, criado_em desc);

-- Quem decide só mexe na decisão; quem envia não aprova o próprio pedido; o carimbo é do banco.
create or replace function reembolso_carimbo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.enviado_por := auth.uid(); new.status := 'enviado'; new.motivo := null;
    new.decidido_por := null; new.decidido_em := null; new.pago_em := null; new.criado_em := now();
    if new.dia > current_date + 1 then raise exception 'O dia do gasto não pode ser no futuro.'; end if;
    if new.arquivo is not null and split_part(new.arquivo, '/', 1) <> new.user_id::text then raise exception 'Comprovante fora da pasta da conta.'; end if;
    return new;
  end if;
  if new.user_id <> old.user_id or new.enviado_por is distinct from old.enviado_por or new.criado_em <> old.criado_em
     or new.dia <> old.dia or new.tipo <> old.tipo or new.valor <> old.valor or new.arquivo is distinct from old.arquivo
     or new.evento is distinct from old.evento or new.descricao is distinct from old.descricao then
    raise exception 'Só a decisão do reembolso muda. Para corrigir valor ou comprovante, peça para a pessoa apagar e enviar de novo.';
  end if;
  if auth.uid() is not null and auth.uid() = old.user_id then raise exception 'Quem pediu não decide o próprio reembolso.'; end if;
  if new.status = 'recusado' and coalesce(trim(new.motivo), '') = '' then raise exception 'Escreva o motivo da recusa: a pessoa vê.'; end if;
  if new.status = 'pago' and old.status not in ('aprovado', 'pago') then raise exception 'Aprove antes de marcar como pago.'; end if;
  if new.status is distinct from old.status then
    new.decidido_por := auth.uid(); new.decidido_em := now();
    new.pago_em := case when new.status = 'pago' then now() else null end;
    if new.status <> 'recusado' then new.motivo := null; end if;
  end if;
  return new;
end $$;
revoke all on function reembolso_carimbo() from public, anon, authenticated;
drop trigger if exists trg_reembolso_carimbo on reembolsos;
create trigger trg_reembolso_carimbo before insert or update on reembolsos for each row execute function reembolso_carimbo();
drop trigger if exists trg_auditoria on reembolsos;
create trigger trg_auditoria after insert or update or delete on reembolsos for each row execute function registrar_auditoria();

alter table reembolsos enable row level security;
drop policy if exists reemb_ler on reembolsos;
create policy reemb_ler on reembolsos for select using (represento(user_id) or area_ok('operacoes') or area_ok('agenda'));
drop policy if exists reemb_criar on reembolsos;
create policy reemb_criar on reembolsos for insert with check (represento_artista(user_id));
drop policy if exists reemb_decidir on reembolsos;
create policy reemb_decidir on reembolsos for update using (area_ok('operacoes')) with check (area_ok('operacoes'));
drop policy if exists reemb_apagar on reembolsos;
create policy reemb_apagar on reembolsos for delete using (represento(user_id) and status = 'enviado');
revoke all on reembolsos from anon;
grant select, insert, update, delete on reembolsos to authenticated;

-- ============================================================================================================
-- v46 (18/12/2026, ideia do Thales, MVP em homolog): reuniões comerciais com artistas. A Isa (Agenda) cola a transcrição;
-- o leitor automático (scripts/ler-reunioes.mjs, GitHub Actions) lê com IA e sugere a etapa do CRM, a próxima ação e o que
-- faltou perguntar. A Isa revisa e aprova: a etapa só conta no funil de artistas depois de aprovada por uma pessoa.
-- Só a Agenda e a administração veem (a transcrição é conversa interna). A leitura (leitura, lida_em) só o leitor grava.
-- Idempotente.
-- ============================================================================================================
create table if not exists reunioes_comerciais (
  id uuid primary key default gen_random_uuid(),
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now(),
  dia date not null default current_date,
  artista text not null check (length(trim(artista)) between 1 and 200),
  artista_ref text check (artista_ref is null or length(artista_ref) <= 100),
  interlocutor text check (interlocutor is null or length(interlocutor) <= 200),
  transcricao text not null check (length(transcricao) between 50 and 200000),
  status text not null default 'aguardando' check (status in ('aguardando', 'lida', 'erro', 'aprovada')),
  tentativas int not null default 0,
  leitura jsonb,
  lida_em timestamptz,
  etapa_final text check (etapa_final is null or etapa_final in ('nao_iniciado', 'iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado', 'perdido', 'pausado')),
  proxima_acao text check (proxima_acao is null or length(proxima_acao) <= 300),
  proxima_data date,
  motivo_perda text check (motivo_perda is null or length(motivo_perda) <= 300),
  notas text check (notas is null or length(notas) <= 2000),
  aprovado_por uuid,
  aprovado_em timestamptz
);
create index if not exists reunioes_com_status_idx on reunioes_comerciais (status, criado_em);
create index if not exists reunioes_com_artista_idx on reunioes_comerciais (lower(artista), dia desc);

create or replace function reuniao_carimbo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.criado_por := auth.uid(); new.criado_em := now(); new.status := 'aguardando'; new.tentativas := 0;
    new.leitura := null; new.lida_em := null; new.aprovado_por := null; new.aprovado_em := null;
    if new.dia > current_date + 1 then raise exception 'A reunião não pode ser no futuro.'; end if;
    return new;
  end if;
  if new.criado_por is distinct from old.criado_por or new.criado_em <> old.criado_em then raise exception 'Quem registrou e quando não mudam.'; end if;
  -- Pessoas (auth.uid() presente) não escrevem a leitura da IA; o leitor automático roda sem usuário.
  if auth.uid() is not null then
    if new.leitura is distinct from old.leitura or new.lida_em is distinct from old.lida_em or new.tentativas <> old.tentativas then
      raise exception 'A leitura é do leitor automático. Para ler de novo, peça uma nova leitura.';
    end if;
    if new.status = 'erro' and old.status <> 'erro' then raise exception 'Status inválido.'; end if;
    if new.status = 'lida' and old.status not in ('lida', 'aprovada') then raise exception 'A leitura é do leitor automático.'; end if;
  end if;
  if new.transcricao is distinct from old.transcricao then
    if old.status = 'aprovada' then raise exception 'Reunião aprovada não muda a transcrição. Reabra antes.'; end if;
    new.status := 'aguardando';
  end if;
  if new.status = 'aguardando' and (old.status <> 'aguardando' or new.transcricao is distinct from old.transcricao) and auth.uid() is not null then
    new.leitura := null; new.lida_em := null; new.tentativas := 0;
  end if;
  if new.status = 'aprovada' then
    if new.etapa_final is null then raise exception 'Escolha a etapa antes de aprovar.'; end if;
    if new.etapa_final in ('perdido', 'pausado') and coalesce(trim(new.motivo_perda), '') = '' then raise exception 'Escreva o motivo (perdido ou pausado).'; end if;
    if old.status <> 'aprovada' then new.aprovado_por := auth.uid(); new.aprovado_em := now();
    else new.aprovado_por := old.aprovado_por; new.aprovado_em := old.aprovado_em; end if;
  else
    new.aprovado_por := null; new.aprovado_em := null;
  end if;
  return new;
end $$;
revoke all on function reuniao_carimbo() from public, anon, authenticated;
drop trigger if exists trg_reuniao_carimbo on reunioes_comerciais;
create trigger trg_reuniao_carimbo before insert or update on reunioes_comerciais for each row execute function reuniao_carimbo();

alter table reunioes_comerciais enable row level security;
drop policy if exists reun_ler on reunioes_comerciais;
create policy reun_ler on reunioes_comerciais for select using (area_ok('agenda'));
drop policy if exists reun_criar on reunioes_comerciais;
create policy reun_criar on reunioes_comerciais for insert with check (area_ok('agenda'));
drop policy if exists reun_mudar on reunioes_comerciais;
create policy reun_mudar on reunioes_comerciais for update using (area_ok('agenda')) with check (area_ok('agenda'));
drop policy if exists reun_apagar on reunioes_comerciais;
create policy reun_apagar on reunioes_comerciais for delete using (area_ok('agenda') and status <> 'aprovada' and (criado_por = auth.uid() or eh_adm()));
revoke all on reunioes_comerciais from anon;
grant select, insert, update, delete on reunioes_comerciais to authenticated;

-- ============================================================================================================
-- v47 (18/12/2026, Isa): um contrato por artista cobrindo várias datas da negociação ("o ideal era um contrato por
-- artista que englobasse todas as datas"). contratos.eventos lista as datas cobertas (ids do Notion ou "p:<id>" das
-- datas do portal); evento_id continua sendo a primeira, para o que já existe seguir igual. A lista não muda depois de
-- enviado (a equipe só tem update na coluna status). Pedir o arquivo de novo reabre o passo "contrato" em todas as datas.
-- Idempotente.
-- ============================================================================================================
alter table contratos add column if not exists eventos text[];
do $$ begin
  alter table contratos add constraint contratos_eventos_ok check (eventos is null or (cardinality(eventos) between 2 and 60 and length(array_to_string(eventos, ',')) <= 6000));
exception when duplicate_object then null; end $$;
create index if not exists contratos_eventos_idx on contratos using gin (eventos);
create or replace function contrato_devolvido_datas() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.eventos is not null then
    delete from checklist where user_id = new.user_id and evento_id = any(new.eventos) and item = 'contrato';
  end if;
  return new;
end $$;
revoke all on function contrato_devolvido_datas() from public, anon, authenticated;
drop trigger if exists trg_contrato_devolvido_datas on contratos;
create trigger trg_contrato_devolvido_datas after update on contratos for each row
  when (new.devolvido_em is not null and new.devolvido_em is distinct from old.devolvido_em) execute function contrato_devolvido_datas();

-- ============================================================================================================
-- v48 (18/12/2026, Thales e Isa): reuniões comerciais aceitam conversa exportada do WhatsApp (fonte) e travam o fechamento
-- de acordo fora do padrão. Se a leitura achou ponto fora do padrão (leitura.fora_do_padrao), aprovar como Ganho comercial
-- ou Contrato assinado exige registrar com quem do time foi alinhado (alinhado). Idempotente.
-- ============================================================================================================
alter table reunioes_comerciais add column if not exists fonte text not null default 'reuniao';
alter table reunioes_comerciais add column if not exists alinhado text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'reunioes_fonte_ok') then
    alter table reunioes_comerciais add constraint reunioes_fonte_ok check (fonte in ('reuniao', 'whatsapp'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reunioes_alinhado_ok') then
    alter table reunioes_comerciais add constraint reunioes_alinhado_ok check (alinhado is null or length(alinhado) <= 300);
  end if;
end $$;

create or replace function reuniao_trava_padrao() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int := 0;
begin
  if new.status = 'aprovada' and new.etapa_final in ('ganho_comercial', 'contrato_assinado') then
    if jsonb_typeof(new.leitura -> 'fora_do_padrao') = 'array' then n := jsonb_array_length(new.leitura -> 'fora_do_padrao'); end if;
    if n > 0 and coalesce(trim(new.alinhado), '') = '' then
      raise exception 'Acordo fora do padrão: alinhe com o time e escreva com quem antes de fechar.';
    end if;
  end if;
  return new;
end $$;
revoke all on function reuniao_trava_padrao() from public, anon, authenticated;
drop trigger if exists trg_reuniao_trava_padrao on reunioes_comerciais;
create trigger trg_reuniao_trava_padrao before insert or update on reunioes_comerciais for each row execute function reuniao_trava_padrao();

-- ============================================================================================================
-- v49 (21/12/2026, entrega da semana): CRM de artistas oficial no portal (primeiro pedaço do banco fora do Notion).
-- Uma linha por artista em negociação: etapa, cidades, próxima ação e data do próximo contato (recall). Toda mudança de
-- etapa fica no histórico (crm_etapas_log), de onde saem as taxas reais de conversão. Aprovar uma reunião comercial
-- atualiza o artista aqui. A importação inicial vem da base Oportunidades do Notion (scripts/importar-crm.mjs, notion_id).
-- Só a Agenda e a administração veem e mudam; apagar, só a administração. Mede etapas, não pessoas. Idempotente.
-- ============================================================================================================
create table if not exists crm_artistas (
  id uuid primary key default gen_random_uuid(),
  artista text not null check (length(trim(artista)) between 1 and 200),
  etapa text not null default 'iniciado' check (etapa in ('nao_iniciado', 'iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado', 'perdido', 'pausado')),
  cidades text check (cidades is null or length(cidades) <= 1000),
  interlocutor text check (interlocutor is null or length(interlocutor) <= 200),
  proxima_acao text check (proxima_acao is null or length(proxima_acao) <= 300),
  proxima_data date,
  motivo_perda text check (motivo_perda is null or length(motivo_perda) <= 300),
  notas text check (notas is null or length(notas) <= 4000),
  conferir text check (conferir is null or length(conferir) <= 300),
  origem text not null default 'portal' check (origem in ('portal', 'notion', 'reuniao')),
  notion_id text unique,
  criado_em timestamptz not null default now(),
  criado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid
);
create unique index if not exists crm_artistas_nome_uk on crm_artistas (lower(trim(artista)));
create index if not exists crm_artistas_recall_idx on crm_artistas (proxima_data) where etapa not in ('contrato_assinado', 'perdido');

create table if not exists crm_etapas_log (
  id bigserial primary key,
  artista_id uuid not null references crm_artistas (id) on delete cascade,
  de text,
  para text not null,
  em timestamptz not null default now(),
  por uuid,
  origem text
);
create index if not exists crm_etapas_log_art_idx on crm_etapas_log (artista_id, em);

create or replace function crm_carimbo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.criado_em := now(); new.criado_por := auth.uid();
  else
    if new.criado_em <> old.criado_em or new.criado_por is distinct from old.criado_por or new.notion_id is distinct from old.notion_id then
      raise exception 'Quem criou, quando e a origem no Notion não mudam.';
    end if;
    -- Uma pessoa salvou: o aviso "conferir" da importação já foi visto.
    if auth.uid() is not null and new.conferir is not distinct from old.conferir then new.conferir := null; end if;
  end if;
  new.artista := trim(new.artista);
  if new.etapa in ('perdido', 'pausado') and coalesce(trim(new.motivo_perda), '') = '' then raise exception 'Escreva o motivo (perdido ou pausado).'; end if;
  new.atualizado_em := now(); new.atualizado_por := auth.uid();
  return new;
end $$;
revoke all on function crm_carimbo() from public, anon, authenticated;
drop trigger if exists trg_crm_carimbo on crm_artistas;
create trigger trg_crm_carimbo before insert or update on crm_artistas for each row execute function crm_carimbo();

create or replace function crm_registra_etapa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.etapa is distinct from old.etapa then
    insert into crm_etapas_log (artista_id, de, para, por, origem)
    values (new.id, case when tg_op = 'INSERT' then null else old.etapa end, new.etapa, auth.uid(), new.origem);
  end if;
  return null;
end $$;
revoke all on function crm_registra_etapa() from public, anon, authenticated;
drop trigger if exists trg_crm_registra_etapa on crm_artistas;
create trigger trg_crm_registra_etapa after insert or update on crm_artistas for each row execute function crm_registra_etapa();

-- Reunião aprovada atualiza o artista no CRM (ou cria, se ele ainda não está lá).
create or replace function reuniao_para_crm() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'aprovada' and old.status is distinct from 'aprovada' and new.etapa_final is not null then
    insert into crm_artistas (artista, etapa, interlocutor, proxima_acao, proxima_data, motivo_perda, origem)
    values (new.artista, new.etapa_final, new.interlocutor, new.proxima_acao, new.proxima_data, new.motivo_perda, 'reuniao')
    on conflict ((lower(trim(artista)))) do update set
      etapa = excluded.etapa,
      interlocutor = coalesce(excluded.interlocutor, crm_artistas.interlocutor),
      proxima_acao = coalesce(excluded.proxima_acao, crm_artistas.proxima_acao),
      proxima_data = coalesce(excluded.proxima_data, crm_artistas.proxima_data),
      motivo_perda = coalesce(excluded.motivo_perda, crm_artistas.motivo_perda),
      origem = 'reuniao', conferir = null;
  end if;
  return null;
end $$;
revoke all on function reuniao_para_crm() from public, anon, authenticated;
drop trigger if exists trg_reuniao_para_crm on reunioes_comerciais;
create trigger trg_reuniao_para_crm after update on reunioes_comerciais for each row execute function reuniao_para_crm();

alter table crm_artistas enable row level security;
drop policy if exists crm_ler on crm_artistas;
create policy crm_ler on crm_artistas for select using (area_ok('agenda'));
drop policy if exists crm_criar on crm_artistas;
create policy crm_criar on crm_artistas for insert with check (area_ok('agenda'));
drop policy if exists crm_mudar on crm_artistas;
create policy crm_mudar on crm_artistas for update using (area_ok('agenda')) with check (area_ok('agenda'));
drop policy if exists crm_apagar on crm_artistas;
create policy crm_apagar on crm_artistas for delete using (eh_adm());
revoke all on crm_artistas from anon;
grant select, insert, update, delete on crm_artistas to authenticated;

alter table crm_etapas_log enable row level security;
drop policy if exists crm_log_ler on crm_etapas_log;
create policy crm_log_ler on crm_etapas_log for select using (area_ok('agenda'));
revoke all on crm_etapas_log from anon, authenticated;
grant select on crm_etapas_log to authenticated;

-- ============================================================================================================
-- v50 (21/12/2026, roteiro comercial V7 do Thales): o CRM e as reuniões passam a usar as 6 etapas do roteiro, cada uma
-- com a sua condição para avançar: abordagem › apresentação › simulação › proposta completa › agenda › formalização,
-- mais "fechado" (contrato assinado), "perdido" (disse não) e "pausado" (sem resposta ou para depois). Novos campos do
-- roteiro: origem do contato, público médio, ticket médio e objeção principal. Etapas antigas são convertidas.
-- ============================================================================================================
alter table crm_artistas drop constraint if exists crm_artistas_etapa_check;
alter table reunioes_comerciais drop constraint if exists reunioes_comerciais_etapa_final_check;
alter table crm_artistas add column if not exists origem_contato text;
alter table crm_artistas add column if not exists publico_medio int;
alter table crm_artistas add column if not exists ticket_medio numeric(10, 2);
alter table crm_artistas add column if not exists objecao text;

create or replace function crm_etapa_v7(e text) returns text language sql immutable as $$
  select case e when 'iniciado' then 'abordagem' when 'interessado' then 'proposta' when 'ganho_comercial' then 'agenda'
    when 'contrato_assinado' then 'fechado' else e end
$$;
update crm_artistas set etapa = crm_etapa_v7(etapa) where etapa in ('iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado');
update crm_etapas_log set de = crm_etapa_v7(de) where de in ('iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado');
update crm_etapas_log set para = crm_etapa_v7(para) where para in ('iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado');
update reunioes_comerciais set etapa_final = crm_etapa_v7(etapa_final) where etapa_final in ('iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado');
update reunioes_comerciais set leitura = jsonb_set(leitura, '{etapa}', to_jsonb(crm_etapa_v7(leitura ->> 'etapa')))
  where leitura ->> 'etapa' in ('iniciado', 'interessado', 'ganho_comercial', 'contrato_assinado');

alter table crm_artistas alter column etapa set default 'abordagem';
alter table crm_artistas add constraint crm_artistas_etapa_check check (etapa in ('nao_iniciado', 'abordagem', 'apresentacao', 'simulacao', 'proposta', 'agenda', 'formalizacao', 'fechado', 'perdido', 'pausado'));
alter table reunioes_comerciais add constraint reunioes_comerciais_etapa_final_check check (etapa_final is null or etapa_final in ('nao_iniciado', 'abordagem', 'apresentacao', 'simulacao', 'proposta', 'agenda', 'formalizacao', 'fechado', 'perdido', 'pausado'));
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'crm_campos_v7_ok') then
    alter table crm_artistas add constraint crm_campos_v7_ok check (
      (origem_contato is null or length(origem_contato) <= 200)
      and (publico_medio is null or publico_medio between 0 and 100000)
      and (ticket_medio is null or ticket_medio between 0 and 10000)
      and (objecao is null or objecao in ('ja_tem_casas', 'ganha_mais_sozinho', 'percentual_baixo', 'esperava_publico', 'ja_tem_booker', 'sem_campanha', 'inseguranca', 'sem_resposta', 'outra')));
  end if;
end $$;
drop index if exists crm_artistas_recall_idx;
create index if not exists crm_artistas_recall_v7_idx on crm_artistas (proxima_data) where etapa not in ('fechado', 'perdido');

-- Trava de acordo fora do padrão: vale ao aprovar a partir da concordância expressa (agenda, formalização, fechado).
create or replace function reuniao_trava_padrao() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int := 0;
begin
  if new.status = 'aprovada' and new.etapa_final in ('agenda', 'formalizacao', 'fechado') then
    if jsonb_typeof(new.leitura -> 'fora_do_padrao') = 'array' then n := jsonb_array_length(new.leitura -> 'fora_do_padrao'); end if;
    if n > 0 and coalesce(trim(new.alinhado), '') = '' then
      raise exception 'Acordo fora do padrão: alinhe com o time e escreva com quem antes de fechar.';
    end if;
  end if;
  return new;
end $$;
revoke all on function reuniao_trava_padrao() from public, anon, authenticated;

-- v51 (22/12/2026, pedido da Isa): nova objeção no CRM, "Não quer circular em formação intimista" (nao_quer_intimista).
alter table crm_artistas drop constraint if exists crm_campos_v7_ok;
alter table crm_artistas add constraint crm_campos_v7_ok check (
  (origem_contato is null or length(origem_contato) <= 200)
  and (publico_medio is null or publico_medio between 0 and 100000)
  and (ticket_medio is null or ticket_medio between 0 and 10000)
  and (objecao is null or objecao in ('ja_tem_casas', 'ganha_mais_sozinho', 'percentual_baixo', 'esperava_publico', 'ja_tem_booker', 'sem_campanha', 'nao_quer_intimista', 'inseguranca', 'sem_resposta', 'outra')));

-- ============================================================================================================
-- v52 (29/12/2026, cenário acelerado aprovado pelo Thales): identidade única de artistas e casas — FUNDAÇÃO (aditivo).
-- Um registro canônico por artista e por casa, para ligar CRM, ficha, conta, contrato e datas por chave estável, no
-- lugar do casamento por texto (crm_artistas.artista, datas_portal.artistas jsonb, perfis.vinculo_nome). A casa já tinha
-- âncora em cadastros_casas, mas presa ao login; aqui ela passa a existir mesmo sem conta.
-- Esta etapa é SÓ ADITIVA: cria as entidades e uma ligação a partir do CRM (nula). Nenhuma tela lê por elas ainda; o
-- backfill a partir do Notion e a conferência (Isa: artistas, Gui: casas) vêm na etapa seguinte, com "zero duplicado".
-- Idempotente. Rollback: como nada lê as tabelas/coluna novas, reverter o commit (ou removê-las) não afeta o portal.
-- ============================================================================================================

-- Entidade canônica de artista. A grafia oficial fica em "nome"; "apelidos" guarda as variações (ex.: YOÚN/YOÙN).
create table if not exists artistas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (length(trim(nome)) between 1 and 200),
  apelidos text[],
  notion_id text unique,                                     -- ponte com a base Artistas do Notion; nulo até casar
  perfil_id uuid references perfis (id) on delete set null,  -- a conta da artista, quando existe
  sensivel boolean not null default false,                   -- artista sensível (espelha artistas_sensiveis)
  conferir text check (conferir is null or length(conferir) <= 300),  -- aviso da importação a conferir (Isa)
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create unique index if not exists artistas_nome_uk on artistas (lower(trim(nome)));

-- Entidade canônica de casa, desacoplada do login: existe mesmo sem conta. cadastro_id liga ao auto-cadastro, quando houver.
create table if not exists casas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (length(trim(nome)) between 1 and 200),
  cidade text check (cidade is null or length(cidade) <= 120),
  notion_casa_id text unique,                                -- ponte com a base Casas do Notion; nulo até casar
  cadastro_id uuid references cadastros_casas (id) on delete set null,
  conferir text check (conferir is null or length(conferir) <= 300),  -- aviso da importação a conferir (Gui)
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create unique index if not exists casas_nome_cidade_uk on casas (lower(trim(nome)), coalesce(lower(trim(cidade)), ''));

-- Ligação a partir do CRM (nula; preenchida no backfill). O texto crm_artistas.artista segue valendo na transição.
alter table crm_artistas add column if not exists artista_id uuid references artistas (id) on delete set null;

-- Carimbo de atualizado_em; criado_em não muda depois de criado.
create or replace function identidade_carimbo() returns trigger
language plpgsql set search_path = public as $$
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' then new.criado_em := old.criado_em; end if;
  return new;
end $$;
drop trigger if exists trg_artistas_carimbo on artistas;
create trigger trg_artistas_carimbo before insert or update on artistas for each row execute function identidade_carimbo();
drop trigger if exists trg_casas_carimbo on casas;
create trigger trg_casas_carimbo before insert or update on casas for each row execute function identidade_carimbo();

-- Acesso: toda a equipe lê (datas, funil e painéis vão usar). Artistas: a Agenda (Isa) cria/edita; Casas: as Operações
-- (Gui). Apagar, só a administração. Nesta etapa nada disso fica exposto para artista/casa logados.
alter table artistas enable row level security;
drop policy if exists artistas_ler on artistas;
create policy artistas_ler on artistas for select using (eh_equipe());
drop policy if exists artistas_criar on artistas;
create policy artistas_criar on artistas for insert with check (area_ok('agenda'));
drop policy if exists artistas_editar on artistas;
create policy artistas_editar on artistas for update using (area_ok('agenda')) with check (area_ok('agenda'));
drop policy if exists artistas_apagar on artistas;
create policy artistas_apagar on artistas for delete using (eh_adm());
revoke all on artistas from anon;
grant select, insert, update, delete on artistas to authenticated;

alter table casas enable row level security;
drop policy if exists casas_ler on casas;
create policy casas_ler on casas for select using (eh_equipe());
drop policy if exists casas_criar on casas;
create policy casas_criar on casas for insert with check (area_ok('operacoes'));
drop policy if exists casas_editar on casas;
create policy casas_editar on casas for update using (area_ok('operacoes')) with check (area_ok('operacoes'));
drop policy if exists casas_apagar on casas;
create policy casas_apagar on casas for delete using (eh_adm());
revoke all on casas from anon;
grant select, insert, update, delete on casas to authenticated;
