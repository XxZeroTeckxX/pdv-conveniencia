// Ajuda: o guia do dia a dia dentro do sistema, para quem está no
// caixa. Primeiro as teclas e a rotina; depois o que fazer quando algo aparece. Frases
// curtas, com os nomes dos botões como estão na tela. Impressa, sai sem o menu.
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { apiGet } from '../api/client.ts';
import type { SettingsResponse } from '../api/types.ts';
import { useLive } from '../components/useLive.ts';
import { networkOrigin } from '../logic/cashier-app.ts';
import { count } from '../logic/text.ts';
import { useCurrentUser, useSingleUser } from '../session/SessionContext.tsx';

function Keys({ rows }: { rows: readonly (readonly [ReactNode, string])[] }) {
  return (
    <div>
      {rows.map(([keys, what]) => (
        <div key={what} className="kv">
          <span>{what}</span>
          <span className="nowrap">{keys}</span>
        </div>
      ))}
    </div>
  );
}

const key = (name: string): ReactNode => <kbd>{name}</kbd>;

const loadSettings = (background: boolean): Promise<SettingsResponse> =>
  apiGet<SettingsResponse>('/api/settings', { background });

export function HelpScreen() {
  const admin = useCurrentUser().role === 'admin';
  // Um usuário só: sem troca de usuário e sessão de 12 horas também no administrador.
  const singleUser = useSingleUser();
  const address = networkOrigin(window.location.origin);
  // A Ajuda diz o que os Ajustes mandam. Sem resposta, o que vem de fábrica.
  const settings = useLive(loadSettings, '').data?.settings;
  const blocked = settings?.stockPolicy === 'block';
  const copyDays = settings?.exportReminderDays ?? 7;
  return (
    <div className="page">
      <div className="page-head">
        <h1>Como usar</h1>
        <button
          type="button"
          className="no-print"
          onClick={() => {
            window.print();
          }}
        >
          Imprimir
        </button>
      </div>

      <div className="help-grid">
        <section className="card">
          <h2>Vender</h2>
          <Keys
            rows={[
              ['Leitor', 'Pôr o produto na venda'],
              [
                <>
                  {key('3')} {key('*')} e o leitor
                </>,
                'Vender 3 iguais',
              ],
              [key('F2'), 'Achar pelo nome (pão, gelo…)'],
              [
                <>
                  {key('↑')} {key('↓')}
                </>,
                'Escolher uma linha',
              ],
              [key('Del'), 'Tirar a linha escolhida'],
              [key('Esc'), 'Apagar o que digitou, ou limpar a venda'],
              [key('F4'), 'Receber'],
            ]}
          />
          <ul>
            <li>
              {blocked
                ? 'Código novo? Digite o nome e o preço na hora. Para vender, lance antes a mercadoria em Entrada.'
                : 'Código novo? Digite o nome e o preço na hora e siga vendendo.'}
            </li>
            <li>O desconto dos combos entra sozinho.</li>
            <li>
              Limpou sem querer? {key('Ctrl')} {key('Z')} traz a venda de volta.
            </li>
          </ul>
        </section>

        <section className="card">
          <h2>Receber</h2>
          <Keys
            rows={[
              [key('F6'), 'Dinheiro'],
              [key('F7'), 'Pix'],
              [key('F8'), 'Débito'],
              [key('F9'), 'Crédito'],
              [key('Enter'), 'Concluir a venda'],
              [key('Esc'), 'Voltar para a venda'],
            ]}
          />
          <ul>
            <li>
              <strong>Dinheiro:</strong> digite quanto o cliente deu e tecle {key('F6')}. O troco
              aparece grande.
            </li>
            <li>
              <strong>Duas formas:</strong> digite 10 e tecle {key('F7')}; depois {key('F6')}{' '}
              completa o resto.
            </li>
            <li>
              <strong>Mudou de forma?</strong> Tecle a outra. <strong>Errou o valor?</strong> Digite
              o certo e tecle a forma de novo. O 0 tira a forma.
            </li>
            <li>Pix e cartão não passam do total: troco só sai do dinheiro.</li>
          </ul>
        </section>

        <section className="card">
          <h2>Todo dia</h2>
          <ol>
            <li>
              <strong>Abra o caixa</strong> com o dinheiro que está na gaveta para o troco.
            </li>
            <li>
              <strong>Venda.</strong> Tirou ou colocou dinheiro na gaveta? Anote em Caixa.
            </li>
            <li>
              <strong>Feche o caixa:</strong> conte a gaveta, confira Pix e cartão, e diga quanto
              fica para o troco de amanhã. O sistema mostra se sobrou ou faltou.
            </li>
          </ol>
          <p>
            Errou o troco ao abrir? Use <strong>Corrigir</strong>, na tela Caixa. Fechou errado? O
            botão <strong>Reabrir o caixa</strong> fica um tempo na mesma tela.
          </p>
        </section>

        <section className="card">
          <h2>Produtos e estoque</h2>
          <ul>
            <li>
              <strong>Cadastrar:</strong> em Produtos, passe o leitor. Ponha o preço e o custo:
              quanto você paga por unidade. É dele que sai o lucro.
            </li>
            <li>
              <strong>O que já está na loja:</strong> na página do produto, use Corrigir quantidade.
              Não conta como lucro.
            </li>
            <li>
              <strong>Chegou mercadoria:</strong> em Entrada, passe o leitor e diga quantas vieram e
              o custo da nota. No fardo, passe o código dele, ou diga quantas unidades tem.
            </li>
            <li>
              <strong>Venceu, quebrou ou sumiu:</strong> na página do produto, use Dar baixa.
            </li>
            <li>
              <strong>Lucro:</strong> em Relatórios. São as vendas menos o custo, as taxas do cartão
              e as perdas.
            </li>
          </ul>
        </section>

        <section className="card">
          <h2>Devolver ou cancelar</h2>
          <ol>
            <li>Ache a venda em Caixa › Procurar venda, ou nas últimas vendas da tela Vender.</li>
            <li>
              Escolha <strong>Devolver itens</strong> ou <strong>Cancelar a venda</strong>.
            </li>
            <li>
              Produto estragado ou aberto? Desmarque <strong>Volta para o estoque</strong>.
            </li>
            <li>Pix e cartão: faça o estorno também na maquininha ou no banco.</li>
          </ol>
        </section>

        <section className="card">
          <h2>Se aparecer na venda</h2>
          <ul>
            <li>
              <strong>Sem estoque</strong> ou <strong>Só há 6:</strong>{' '}
              {blocked
                ? 'tire o produto da venda, ou lance antes a mercadoria em Entrada.'
                : 'pode vender. Falta lançar a mercadoria em Entrada.'}
            </li>
            <li>
              <strong>Confira a validade:</strong> no sistema só há vencido. Olhe o produto.
            </li>
            <li>
              <strong>Fora de linha:</strong> tire o produto da venda ({key('Del')}). Para vender,
              volte ele em Produtos.
            </li>
            <li>
              <strong>O preço mudou:</strong> alguém mudou o cadastro. Confira o total com o
              cliente.
            </li>
            <li>
              <strong>Gravando a venda:</strong> espere e não feche o programa. Se a rede cair, ele
              tenta de novo sozinho e não cobra duas vezes.
            </li>
            <li>
              <strong>Vendas para conferir:</strong> clique em <strong>Enviar de novo</strong>. Se a
              venda já entrou, o sistema avisa e não grava outra.
            </li>
          </ul>
        </section>

        <section className="card">
          <h2>Sem conexão</h2>
          <ul>
            <li>Veja se o outro computador está ligado e se os cabos de rede estão no lugar.</li>
            <li>Não precisa fechar nada: o sistema volta sozinho.</li>
            <li>Faltou luz? Espere uns minutos depois de ligar.</li>
            <li>
              O app não abre? Venda pelo navegador:{' '}
              {address === null ? (
                'use o endereço de Ajustes › App do caixa, sem o /instalar.'
              ) : (
                <>
                  digite nele <strong>{address}</strong>
                </>
              )}
            </li>
          </ul>
        </section>

        <section className="card">
          <h2>PIN</h2>
          <ul>
            <li>Errou 5 vezes? Espere 30 segundos e tente de novo.</li>
            {singleUser ? (
              <li>Esqueceu? Quem instalou o sistema cria outro, no computador do servidor.</li>
            ) : (
              <>
                <li>Esqueceu? O administrador cria outro em Ajustes › Usuários.</li>
                <li>Outra pessoa vai usar o caixa? Tecle {key('F12')}.</li>
              </>
            )}
            <li>
              {admin && !singleUser
                ? 'O administrador sai sozinho depois de 30 minutos sem usar; os donos, depois de 12 horas.'
                : 'O sistema pede o PIN de novo depois de 12 horas sem uso.'}
            </li>
          </ul>
        </section>

        {admin && (
          <section className="card">
            <h2>Cópia de segurança</h2>
            <ul>
              <li>
                O sistema faz cópias sozinho.{' '}
                {copyDays === 7 ? 'Toda semana' : `A cada ${count(copyDays, 'dia', 'dias')}`}, baixe
                uma em <Link to="/ajustes/backup">Ajustes › Backup</Link>, copie para um pen drive
                e, num computador com internet, ponha no Google Drive.
              </li>
              <li>
                <strong>Relógio fora de hora:</strong> acerte a data e a hora do Windows no
                computador do servidor.
              </li>
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
