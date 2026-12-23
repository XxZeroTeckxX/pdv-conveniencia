; Incluído pelo electron-builder no instalador do app do caixa (nsis.include em
; electron-builder.json).
;
; Desinstalação: o app, ao abrir, se registra para iniciar com o Windows no "Run"
; do usuário, com o nome fixo de src/login-item.ts. Aqui apagamos esse registro (e a
; marca de "habilitado" que o Windows guarda ao lado); sem isso, o Windows continuaria
; tentando abrir, a cada login, um programa que não existe mais.
; Numa atualização (instalador novo por cima do antigo) o registro fica: o app novo
; continua abrindo sozinho no próximo login.
; Apagar um valor que não existe não dá erro.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "PDVConvenienciaCaixa"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "PDVConvenienciaCaixa"
  ${endIf}
!macroend
