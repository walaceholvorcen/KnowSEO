-- 0026: ferramenta interna. Só administrador da agência enxerga dado.
--
-- Até aqui qualquer usuário com login via a própria conta (workspace_members)
-- e podia criar outras. O produto deixou de ter cliente logando: quem não
-- está em agencia_admins não vê, não cria e não altera NADA, mesmo que
-- consiga um login e fale direto com a API do banco, sem passar pelo app.
--
-- Todas as policies das tabelas de conteúdo passam por auth_workspace_ids(),
-- então a porta inteira se fecha numa função só.
--
-- Segura para rodar mais de uma vez. Não apaga nem altera dado de cliente.

-- Administrador com confirmação em duas etapas ligada só conta como
-- administrador depois de digitar o código (aal2). Roubar a senha não basta,
-- nem indo direto na API. Quem ainda não ligou continua entrando com senha.
create or replace function eh_admin_da_agencia()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (select 1 from agencia_admins where user_id = auth.uid())
     and (
       coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
       or not exists (
         select 1 from auth.mfa_factors
          where user_id = auth.uid() and status = 'verified'
       )
     );
$$;

revoke all on function eh_admin_da_agencia() from public, anon;
grant execute on function eh_admin_da_agencia() to authenticated;

create or replace function auth_workspace_ids()
returns setof uuid
language sql
security definer
stable
set search_path = public
as $$
  select id from workspaces where eh_admin_da_agencia();
$$;

-- Criar conta e vincular pessoas: só administrador.
drop policy if exists "authenticated users can create workspaces" on workspaces;
drop policy if exists "only agency admins create workspaces" on workspaces;
create policy "only agency admins create workspaces"
  on workspaces for insert
  with check (eh_admin_da_agencia());

drop policy if exists "users can join only a workspace nobody owns yet" on workspace_members;
drop policy if exists "only agency admins link themselves" on workspace_members;
create policy "only agency admins link themselves"
  on workspace_members for insert
  with check (user_id = auth.uid() and eh_admin_da_agencia());

drop policy if exists "members can read own membership rows" on workspace_members;
drop policy if exists "only agency admins read memberships" on workspace_members;
create policy "only agency admins read memberships"
  on workspace_members for select
  using (workspace_id in (select auth_workspace_ids()));

-- Sobrou sem uso com a policy acima.
drop function if exists workspace_sem_membros(uuid);
