# LGPD: consentimento e exclusão de conta

## Consentimentos (`/me/consents`)

- **Registro só de inclusão:** a tabela `user_consents` guarda cada aceite ou revogação, com a versão
  do documento. O estado atual é o último registro de cada tipo.
- **Versões vigentes:** ficam em `CONSENT_VERSIONS` (packages/contracts/src/privacy.ts).
  - Mudou o texto dos termos ou da política? Atualize a versão. O app vê `pending` e pede o aceite de
    novo.
- **Termos e privacidade não se revogam.** O caminho é excluir a conta.
- **Revogar `health_data`** apaga as medidas de saúde e zera `users.health_consent_at`.

## Exclusão (`DELETE /me` com `{"confirm":"EXCLUIR"}`)

O que acontece, numa transação:

| Dado                                                      | Destino                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Nome, e-mail, telefone, CPF, nascimento, sexo, foto       | anonimizados na linha do usuário (status `deleted`)                                   |
| Sessões, senha (accounts), verificações, aparelhos (push) | apagados                                                                              |
| Medidas de saúde e treinos                                | apagados                                                                              |
| Equipe de academia (gestor/recepção)                      | removido                                                                              |
| Assinatura                                                | cancelada (e a recorrência na Appmax antes)                                           |
| Pagamentos, check-ins, repasses, consentimentos           | **mantidos**, ligados à linha anonimizada (obrigação fiscal e prova de consentimento) |

- **Dono de academia não exclui pelo app.** O suporte transfere ou encerra a academia antes.
- **Dados na Appmax** (cliente, pedidos) ficam com ela, que também é controladora para fins fiscais.
  Se o titular pedir, abra o pedido de exclusão com a Appmax.
