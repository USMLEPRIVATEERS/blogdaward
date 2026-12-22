-- =============================================
-- WARD ACADEMY - Papel 'assistente' (o acesso do Claude)
-- =============================================
-- Pedido do Marcos (22/12/2026): um acesso proprio para o Claude abrir as telas
-- do painel e conferir o que foi publicado, separado do login dele.
--
-- O que este arquivo faz: SO acrescenta 'assistente' a lista de papeis que a
-- coluna users.role aceita. Nao altera nenhuma linha, nenhuma funcao e nenhuma
-- politica. A conta em si e criada pelo Marcos na tela Membros.
--
-- O que o papel pode e nao pode fica no servidor (api/data/query.js):
--   - le e edita como um mentor, para conferir as telas;
--   - em `users`: nao cria, nao apaga, nao muda papel, senha, CPF nem vinculo
--     de login de ninguem, so altera aluno/assessoria/externo e um por vez;
--   - nao recebe CPF nem dado de redefinicao de senha;
--   - nao escreve na agenda dos mentores (mentor_settings e
--     mentor_availability_*).
-- NAO e um papel 'mentor_%' de proposito: as funcoes e politicas do banco que
-- usam `role LIKE 'mentor_%'` (is_mentor, check_mentor_role, listas de
-- mentores) continuam sem enxergar este acesso como mentor.
--
-- A lista abaixo e a do sql/82_parceria_donato.sql mais 'assistente'.
-- Seguro de rodar mais de uma vez.
-- =============================================

BEGIN;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
    CHECK (role IN (
        'aluno',
        'assessoria',
        'externo',
        'mentor_marcos',
        'mentor_iria',
        'mentor_guilherme',
        'mentor_fernando',
        'parceiro_donato',
        'assistente',
        'mentor',
        'admin'
    ));

COMMIT;

-- Conferencia: tem de aparecer 'assistente' na lista.
SELECT pg_get_constraintdef(oid) AS papeis_aceitos
FROM pg_constraint
WHERE conname = 'users_role_check';

-- =============================================
-- VOLTA (desfazer). So funciona se nenhum usuario estiver com o papel
-- 'assistente': antes, inative ou apague a conta na tela Membros e confira com
--   SELECT id, status FROM public.users WHERE role = 'assistente';
-- =============================================
-- BEGIN;
-- ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
-- ALTER TABLE public.users ADD CONSTRAINT users_role_check
--     CHECK (role IN (
--         'aluno', 'assessoria', 'externo',
--         'mentor_marcos', 'mentor_iria', 'mentor_guilherme', 'mentor_fernando',
--         'parceiro_donato', 'mentor', 'admin'
--     ));
-- COMMIT;
