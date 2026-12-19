# Instrukcje dla agenta: Kapi-Studio

## Zakres projektu
- To klientowa aplikacja React 19 + TypeScript do montażu wideo, uruchamiana przez Vite.
- Główny proces działa w `src/components/StudioApp.tsx`; stan projektu i historia cofania są zarządzane przez `src/hooks/useProject.ts`.
- Interfejs jest polskojęzyczny. Zachowuj istniejące polskie komunikaty, etykiety i nazwy akcji, chyba że zadanie jednoznacznie wymaga zmiany języka.
- `GEMINI_API_KEY` jest tajnym kluczem serwera. Nigdy go nie dodawaj do kodu klienckiego, plików `.env` ani commitów.

## Najczęstsze komendy
- Instalacja zależności: `npm install`
- Uruchomienie aplikacji i serwera dev: `npm run dev`
- Pełny build produkcyjny: `npm run build`
- Kontrola typów: `npm run lint`
- Testy: `npm test`
- Podgląd zbudowanej aplikacji: `npm run preview`

Uruchamiaj `npm run lint` i testy po zmianach logiki lub typów. Uruchom `npm run build` po zmianach wpływających na bundlowanie, assety, konfigurację Vite albo serwer. Nie uruchamiaj zbędnego pełnego builda przy małej zmianie treści lub stylu.

## Organizacja kodu
- `src/App.tsx` i `src/main.tsx`: bootstrap aplikacji i providerów.
- `src/components/`: widoki i komponenty UI; `StudioApp.tsx` integruje zakładki i akcje.
- `src/hooks/useProject.ts`: stan projektu, autosave, historia undo/redo i operacje mutujące.
- `src/core/timelineEngine.ts`: czysta logika osi czasu, sekwencji, trimowania, eksportu napisów i projektów.
- `src/core/storage.ts`: IndexedDB, fallback localStorage i rejestr obiektowych URL.
- `src/core/mediaProber.ts`, `audioExtractor.ts`, `videoExporter.ts`: metadane i operacje multimedialne.
- `src/types/project.ts`: kanoniczne typy stanu projektu i kontrakty danych.
- `server.ts`: Express, API napisana po stronie serwera i integracja Gemini.
- `src/assets/` i `public/`: pliki statyczne. Nie modyfikuj `dist/` ani `node_modules/` ręcznie.

## Konwencje implementacyjne
- Przede wszystkim używaj istniejących komponentów, typów i funkcji; nie duplikuj logiki obecnej w `timelineEngine.ts` lub `useProject.ts`.
- Drobne zmiany preferuj w miejscach odpowiadających ich warstwie:
  - zmiana danych/toków projektu: `useProject.ts` i typy w `src/types/project.ts`;
  - operacje na osi czasu: funkcje czyste w `timelineEngine.ts`;
  - komponent UI: właściwy plik w `src/components/`;
  - trwałość danych: `storage.ts`;
  - integracje AI/klucze: `server.ts`, nigdy komponenty React.
- Mutacje stanu projektu wykonywane przez interakcje użytkownika przeprowadzaj przez `commitState` lub odpowiednią istniejącą funkcję z `useProject.ts`. Nie zapisuj osobnego równoległego stanu, jeśli stan projektu jest już źródłem prawdy.
- Przy zmianie `ProjectState` lub jego podtypów aktualizuj migrację i serializację w `timelineEngine.ts`, typy w `src/types/project.ts` oraz testy. Zachowuj zgodność ze schematem projektu i wersją `projectSchemaVersion`.
- `sanitizeProjectForStorage` usuwa nietrwałe odnośniki, a `rehydrateMediaRefs` przywraca live handles po undo/redo i odtworzeniu projektu. Nie pomijaj tych kroków przy dodawaniu nowych pól z `File`, `Blob` lub `blob:` URL.
- Operacje na oś czasu muszą zachowywać minimalne czasy, granice mediów, prędkość odtwarzania i spójny `timelineStart`. Preferuj istniejące helpery `resequenceTimelineItems`, `splitTimelineItemAtTime`, `trimTimelineItemAtEdge` i podobne.
- UI utrzymuj w ciemnym stylu istniejącym w `src/index.css` i komponentach. Reuse klas Tailwind, zmiennych CSS oraz wzorców focus/disabled/hover, zamiast wprowadzać nowy system wyglądu.
- Dodawaj typy TypeScript zamiast `any`. Szczególnie sprawdzaj wartości pochodzące z API i `JSON`, zmienne o nieznanym kształcie oraz dane użytkownika.
- Nie usuwaj i nie zastępuj istniejących błędów stanu, historii, autosave ani obiektowych URL bez przejścia ścieżki użycia i testów regresyjnych.

## Testowanie i walidacja
- Testy node są w `src/core/*.test.ts` i uruchamiane przez `tsx --test`.
- Do zmiany logiki osi czasu, trimowania, sekwencji, napisów lub transkrypcji dodaj mały test regresyjny w istniejącym odpowiednim pliku testowym.
- Testy powinny weryfikować zachowanie, szczególnie granice, wartości brzegowe i niezmienniki czasu/danych.
- Po zmianie danych przechowywanych lokalnie sprawdź też ścieżkę migracji, autosave i przywracanie media refs.
- Przed zakończeniem potwierdź wynik minimalną walidacją: zwykle `npm run lint` oraz właściwy test lub build.

## Bezpieczne zmiany i sekret
- Nie commituj `.env`, kluczy API, wygenerowanego `dist/` ani zasobów lokalnego cache.
- Endpointy serwera używają Gemini po stronie serwera i mają walidować payload oraz obsługiwać błędy/retry. Nie przenoś logiki klucza ani tajnych żądań do Vite.
- Nie modyfikuj `.github/workflows/static.yml` bez potrzeby i zachowaj zgodność GitHub Pages.

## OAuth i Google Drive — krytyczne szczegóły
- Aktywne widoki logowania w GoogleDriveModal.tsx i ExportView.tsx używają googleSignIn() z src/core/googleDriveAuth.ts.
- Aktywny przepływ to Firebase Authentication GoogleAuthProvider + signInWithPopup(). Token Google Drive pochodzi z GoogleAuthProvider.credentialFromResult().
- Konfiguracja Firebase ma authDomain: kapi-kluska.firebaseapp.com. Popup/handler OAuth obsługuje ta domena; nie twórz callbacku /auth/callback ani /__/auth/handler pod adresem Cloud Run.
- Dodatkowe hostnames wdrożeń (*.run.app) należy dodać do Firebase Console → Authentication → Settings → Authorized domains. To nie jest ta sama lista co Authorized JavaScript origins klienta GIS.
- Jeśli ręcznie odtwarzasz OAuth Web client dla Firebase, korzystaj z instrukcji Firebase i zachowaj handler https://kapi-kluska.firebaseapp.com/__/auth/handler. Popup Firebase nie eliminuje wewnętrznego handlera Firebase.
- src/core/googleDrive.ts zawiera pomocniczy bezpośredni kod Google Identity Services (GIS), ale aktualne widoki nie są z nim zintegrowane. VITE_GOOGLE_CLIENT_ID nie steruje aktywnym logowaniem Firebase.
- Aktualnie funkcja importu wyszukuje media w całym Dysku, więc aktywny Firebase provider prosi o pojedynczy zakres https://www.googleapis.com/auth/drive. Nie zastępuj go zakresem drive.file bez wdrożenia Google Picker i sprawdzenia wpływu na import istniejących plików.
- Nie umieszczaj OAuth client secret ani GEMINI_API_KEY w frontendzie, repozytorium ani zmiennych VITE_....