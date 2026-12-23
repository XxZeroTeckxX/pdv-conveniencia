-- 0014: o troco inicial digitado errado se corrige com o caixa aberto (D-060). O gatilho da
-- 0005 (refeito na 0012) só deixava fechar e reabrir: agora aceita também mudar só o troco
-- inicial de um caixa aberto. O valor de antes fica na auditoria (cash_opening_corrected).
DROP TRIGGER cash_sessions_only_close_or_reopen;

CREATE TRIGGER cash_sessions_only_close_or_reopen
BEFORE UPDATE ON cash_sessions
WHEN NOT (
  NEW.id = OLD.id AND NEW.business_date = OLD.business_date
  AND NEW.opened_at = OLD.opened_at AND NEW.opened_by_user_id IS OLD.opened_by_user_id
  AND NEW.opened_by = OLD.opened_by
  AND NEW.suggested_float_cents IS OLD.suggested_float_cents
  AND (
    (
      NEW.opening_float_cents = OLD.opening_float_cents
      AND (
        (OLD.status = 'open' AND NEW.status = 'closed' AND NEW.reopen_count = OLD.reopen_count)
        OR (
          OLD.status = 'closed' AND NEW.status = 'open'
          AND NEW.reopen_count = OLD.reopen_count + 1
        )
      )
    )
    OR (
      NEW.opening_float_cents <> OLD.opening_float_cents
      AND OLD.status = 'open' AND NEW.status = 'open' AND NEW.reopen_count = OLD.reopen_count
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'O caixa só pode ser fechado, reaberto ou ter o troco inicial corrigido');
END;
