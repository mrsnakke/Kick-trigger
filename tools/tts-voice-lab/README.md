# TTS Voice Lab

Espacio de pruebas aislado para recuperar y verificar las voces neuronales de NaturalVoiceSAPIAdapter. No afecta al backend mientras se experimenta.

## Estructura
- `diagnostics/` scripts para inspeccionar registro, tokens SAPI, adapter logs, salidas de audio.
- `repair/` scripts de reparación. **Usa `00-Setup-All.ps1` como punto de entrada**.
- `tests/` scripts de test de audio por nombre → generan WAVs y pueden reproducir.
- `vendor/` binarios descargados (zip del adapter v0.2.9).
- `reports/` reportes JSON de reparación/tests.
- `tests/wav/` audios generados.

## Raiz del problema (hallazgo clave)
En 26H2 el adapter se desregistró y, además, las **voces online de Edge** fallaron globalmente con `Invalid HTTP status` porque Microsoft cambió el host WebSocket. La solución adoptada es **parchear la URL del WebSocket** del DLL para usar el **host nuevo** `api.msedgeservices.com` manteniendo el token/version legacy (v1). Esto resuelve **todas las voces online (incluida Ximena)** sin cambiar la app.

## ¿Por qué no solo esperar a la release del adapter?
El mantenimiento del adapter trabaja en el fix (issue #120). No hay release nueva aún. El parche de la URL es la manera más directa para restaurar TODAS las 7 voces **manteniendo** el ruteo por SAPI (dispositivos de audio 0/1/5 intactos) y sin reescribir la lógica de audio de la app.

## Reparación / Setup completo (recomendado)
El script `00-Setup-All.ps1` hace todo idempotente (se puede repetir):

```powershell
# Desde tools/tts-voice-lab/repair
powershell -ExecutionPolicy Bypass -File .\00-Setup-All.ps1
```

Lo que hace:
1. Se auto-eleva (pide UAC).
2. **Parchea** la URL WebSocket en ambos DLLs (`x64`, `x86`) al host nuevo (crea `.bak` la primera vez).
3. **Re-registra** el adapter (`regsvr32 /s`).
4. **Expone la voz OneCore "Raul"** al árbol SAPI Desktop (reg copy).
5. **Verifica**: cuenta voces SAPI y comprueba las 7 voces objetivo (Sabina, Raul, Alvaro, Elvira, Ximena, Dalia, Jorge).

Opciones:
- `-AdapterPath "E:\Sapi5_v029"` (override autodetección: `E:\Sapi5_v029`, `E:\Sapi5`, `C:\Sapi5`)

## Probar audio
Tras la reparación, prueba en vivo todas las voces:

```powershell
# Desde tools/tts-voice-lab/tests
powershell -ExecutionPolicy Bypass -File .\02-Test-Voices.ps1 -Play
```

Opcional: forzar salida por un dispositivo de audio SAPI (índice): `-OutputIndex 0`.

Esto renderiza WAVs a `tests/wav/` y reproduce por el dispositivo indicado (o por defecto). Las 7 voces deben dar ~4s y mostrar `OK`.

## Reportes
- `reports/setup-report.json` (de `00-Setup-All.ps1`) — estados de parche, regsvr32, token Raul, resultados por voz.
- `reports/repair-report.json` (de `01-Repair-Adapter.ps1`) — reparación legado.
- `reports/voice-test.json` — métricas de renderizado/reproducción.

## Lo que se aplicó a la app
Para que todo siga funcionando tras reiniciar el backend, se aplicaron los siguientes cambios en el proyecto:

1. `modules/triggers/TTS2/config.json`
   - `voiceAliases` corregidos a los índices actuales: `1:0`, `3:1`, `21:20`, `22:21`, `23:22`, `24:23`, `25:24`
2. `modules/triggers/TTS2/tts-data.json`
   - `FORCE_SABINA` cambiado de `true` → `false`
3. `modules/triggers/TTS2/index.js` (robusto ante cambios de orden del adapter)
   - Resolución de voz **por nombre** (SAPI). Para cada voz, PowerShell busca por substring (`GetDescription() -like "*Nombre*"`). Si no la encuentra, cae al índice configurado.
   - `speakSegmented` recibe `voiceName` (derivado de `VOICE_NAMES[alias]`) y `voiceSelectLines()` construye la selección robusta.
   - `enqueue` y `handleSpeakNow` usan el nombre; `FORCE_SABINA` fuerza a `Sabina`.
   - `speakPS` mantenido (no usado) sin cambios funcionales relevantes.

Estos cambios evitan que el futuro movimiento de índices rompa las voces.

## Notas sobre el parche del DLL
- El DLL parcheado apunta al host `api.msedgeservices.com/tts/cognitiveservices/websocket/v1` con `Ocp-Apim-Subscription-Key` y `Sec-MS-GEC-Version=1-142.0.3595.94` (token v1 legacy).
- Solo se modifica la cadena Unicode del WebSocket. La cadena ANSI de la lista de voces se deja tal cual (la lista legacy aún responde 200 y el adapter usa caché).
- Se crea `.bak` para restaurar fácilmente en caso de necesidad (e.g. restaurar desde `NaturalVoiceSAPIAdapter_v0.2.9_x86_x64.zip`).
- Si el mantenedor del adapter lanza una versión oficial con el fix, es mejor **usar esa release** e instalarla de forma estándar (el parche deja de ser necesario).
- `C:\Users\MrSna\AppData\Local\NaturalVoiceSAPIAdapter\log.txt` registra éxitos de creación de voces cloud tras el parche.

## Diagnóstico rápido
- `diagnostics/env.ps1` info del sistema.
- `diagnostics/adapter-logs.ps1` últimos logs del adapter.
- `diagnostics/outputs.ps1` salidas de audio SAPI e índices de voces objetivo.
- `tests/scan-dll.js` + `tests/dump-region.js` para inspeccionar cadenas en DLL.
- `tests/patch-adapter-url.js` parcheador directo (Node).

## Mapeo índices (actual)
Con el adapter re-registrado + parcheado:
1→0 (Sabina), 3→1 (Raul), 21→20 (Alvaro), 22→21 (Elvira), 23→22 (Ximena), 24→23 (Dalia), 25→24 (Jorge).
La resolución por nombre del backend hace que estos índices sean informativos, no críticos.