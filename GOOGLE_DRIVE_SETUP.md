# Konfiguracja logowania Google i Dysku Google

## Aktywny sposób logowania

Kapi-Studio używa Google Identity Services (GIS) i tokenowego popupu Google: `google.accounts.oauth2.initTokenClient()`.

Aplikacja nie korzysta już z Firebase `signInWithPopup()`, Firebase auth handlera ani powrotu OAuth przez `sessionStorage`. To celowe: na części urządzeń z Androidem/Chrome handler Firebase może zwrócić błąd `Unable to process request due to missing initial state`, mimo że użytkownik poprawnie zalogował się w Google.

GIS zwraca token dostępu bezpośrednio do aplikacji przez popup JavaScript. Token jest przechowywany wyłącznie w pamięci bieżącej karty; nie trafia do localStorage, IndexedDB, plików projektu ani URL. Po odświeżeniu strony należy ponownie połączyć konto. Po wygaśnięciu tokenu aplikacja prosi o ponowną autoryzację.

## 1. OAuth Web Client

W Google Cloud Console wybierz projekt powiązany z Kapi-Studio i otwórz **Google Auth Platform / APIs & Services → Credentials**.

Użyj klienta OAuth typu **Web application**. Jego publiczny Client ID jest używany przez przeglądarkę. Client Secret nie może trafić do kodu frontendu, zmiennej `VITE_...`, pliku .env ani repozytorium.

W sekcji **Authorized JavaScript origins** dodaj dokładne adresy hostów, z których otwierasz aplikację:

- `https://piotrgozdziecki.github.io`
- `https://ais-dev-r2nvu2df7g4qogyif4p6yg-616737350979.europe-west1.run.app` — środowisko dev, jeżeli jest używane.
- `https://ais-pre-r2nvu2df7g4qogyif4p6yg-616737350979.europe-west1.run.app` — środowisko pre, jeżeli jest używane.
- `http://localhost:5173` — wyłącznie do lokalnego developmentu.

Wpisuj wyłącznie origin: protokół + hostname + ewentualny port. Nie dodawaj ścieżek, np. `/didiidd/`.

Dla aktualnego przepływu GIS token popup **nie wymaga Authorized redirect URI ani callbacku Firebase**. Nie dodawaj `/__/auth/handler` jako callbacka aplikacji.

## 2. Client ID w buildzie

W GitHub → repozytorium `piotrgozdziecki/didiidd` → Settings → Secrets and variables → Actions → Variables ustaw:

- Nazwa: `VITE_GOOGLE_CLIENT_ID`
- Wartość: publiczny Client ID typu Web application z poprzedniego kroku.

To identyfikator publiczny, nie sekret. Workflow GitHub Actions wstrzykuje go podczas budowania aplikacji. Lokalnie tę samą zmienną można ustawić w pliku .env.

Nigdy nie twórz zmiennej `VITE_GOOGLE_CLIENT_SECRET` i nie umieszczaj Client Secret w aplikacji przeglądarkowej.

## 3. Google Drive API i ekran zgody

1. W Google Cloud Console → APIs & Services → Library włącz **Google Drive API**.
2. W Google Auth Platform skonfiguruj branding i ekran zgody OAuth.
3. Upewnij się, że żądane zakresy obejmują:
   - `openid`
   - `email`
   - `profile`
   - `https://www.googleapis.com/auth/drive`
4. Jeżeli aplikacja ma status testowy, dodaj konto używane do logowania jako test user.
5. Sprawdź status weryfikacji OAuth. Zakres Drive jest szeroki i może wymagać dodatkowej weryfikacji przed publicznym udostępnieniem wszystkim użytkownikom.

Pełny zakres `drive` jest na razie celowy: własna przeglądarka Kapi-Studio wyszukuje materiały w istniejących folderach całego Dysku. Zamiana go na `drive.file` bez Google Picker ograniczyłaby widoczność plików i mogłaby zepsuć obecny import.

## 4. Firebase

Logowanie do Dysku Google nie przechodzi już przez Firebase Authentication. W szczególności nie korzysta z domeny `kapi-kluska.firebaseapp.com` jako OAuth handlera, więc ustawienie Firebase Authorized domains nie rozwiązuje ani nie powoduje błędu GIS `origin_mismatch`.

Nie usuwaj projektu Firebase ani jego konfiguracji z innych części środowiska. W tej funkcji źródłem autoryzacji jest Google Identity Services, a nie Firebase popup/redirect.

## 5. Diagnostyka

- **Google odrzuca domenę / origin mismatch** — dodaj dokładny origin aplikacji do Authorized JavaScript origins używanego klienta OAuth. Dla GitHub Pages jest to `https://piotrgozdziecki.github.io`, bez ścieżki.
- **Nie przyznano zakresu Drive** — sprawdź ekran zgody i zakres `https://www.googleapis.com/auth/drive`; w razie potrzeby usuń wcześniejsze uprawnienie Kapi-Studio na koncie Google i połącz ponownie.
- **Błąd 403 / API disabled** — włącz Google Drive API w tym samym projekcie Google Cloud, do którego należy klient OAuth.
- **Błąd 401 / sesja wygasła** — kliknij ponownie przycisk łączenia z Google. Tokeny GIS są krótkotrwałe i trzymane tylko w pamięci.
- **Popup blocked** — zezwól przeglądarce na wyskakujące okna dla domeny aplikacji i ponów próbę.
- **Biblioteka GIS nie ładuje się** — sprawdź połączenie z `accounts.google.com` i ewentualne blokady skryptów/rozszerzeń.

## 6. Test po wdrożeniu

1. Otwórz `https://piotrgozdziecki.github.io/didiidd/` w Chrome na telefonie.
2. Otwórz Dysk Google i wybierz **Połącz z Google**.
3. Powinien pojawić się popup Google. Aplikacja nie powinna już przenosić Cię na pustą stronę `kapi-kluska.firebaseapp.com/__/auth/handler`.
4. Po zgodzie sprawdź, czy aplikacja pokazuje konto oraz listę projektów.
5. Zaimportuj jeden plik wideo lub audio.
6. Zapisz projekt, odśwież listę i wczytaj kopię.
7. Wykonaj testowy eksport do folderu Kapi-Studio na Dysku.

Zielony build potwierdza TypeScript, testy i kompilację. Nie potwierdza ustawień prywatnego projektu Google Cloud ani autoryzacji na konkretnym koncie — ten test trzeba wykonać w przeglądarce użytkownika.
