# System Zarządzania Cyfrowymi Aktywami (Ścieżka B — Ethereum Sepolia)

Kompletny system zarządzania cyfrowymi aktywami (np. biletami na wydarzenia) spełniający wszystkie wymagania **R1–R14** (poziom **5.0**) w oparciu o publiczny blockchain **Ethereum Sepolia (Chain ID: `11155111`)**.

---

## Architektura i podział odpowiedzialności (Ścieżka B)

- **Smart Contract ([contracts/AssetRegistry.sol](contracts/AssetRegistry.sol))**:
  - Przechowuje kanoniczny stan aktywów (`uuid`, `owner`, `status: ACTIVE | REDEEMED`).
  - Wymusza reguły uprawnień: `issue()` tylko dla `admin` (deployer), `transfer()` i `redeem()` wyłącznie dla aktualnego `owner` oraz gdy `status == ACTIVE`.
  - Emituje zdarzenia (`AssetIssued`, `AssetTransferred`, `AssetRedeemed`) tworzące niemodyfikowalny dziennik operacji (R9).
- **Aplikacja webowa (`frontend/`, React + Vite + TypeScript + ethers.js v6)**:
  - **Zero centralnej bazy danych (R11)** — cały stan oraz historia zdarzeń (`queryFilter`) są czytane bezpośrednio z kontraktu przez RPC.
  - **Klucze po stronie klienta (R7)** — klucze prywatne użytkowników (`Alice`, `Bob`, `Charlie`) są przechowywane wyłącznie lokalnie w `localStorage` przeglądarki.
  - **Odporność na awarię RPC (R12)** — przełącznik *„Symuluj awarię RPC #1”* blokuje `RPC_PRIMARY` i kieruje wszystkie odczyty oraz zapisy przez `RPC_SECONDARY`.
  - **Panel testów niskopoziomowych (T7, T8, T13, T14)** — wysyłka transakcji bez podpisu/z cudzym podpisem, generator i ponowna wysyłka surowego `Raw TX hex` (replay), generator konfliktu dwóch transakcji z tym samym `nonce` wysyłanych równolegle (`Promise.all`) przez `RPC_PRIMARY` i `RPC_SECONDARY`.
- **Niezależny skrypt weryfikujący ([scripts/verify.js](scripts/verify.js))**:
  - Łączy się bezpośrednio z `RPC_SECONDARY` (bez udziału frontendu) i odczytuje właściciela, status, pełną historię zdarzeń oraz numer najnowszego bloku (Test T10).
- **Warstwa infrastruktury (Ethereum Sepolia)**:
  - Zapewnia replikację stanu między niezależnymi dostawcami RPC (R11), deterministyczne rozstrzyganie konfliktujących operacji o tym samym `nonce` (R13) oraz zbieżność do jednego kanonicznego stanu po finalizacji bloku (R14).

---

## Struktura projektu

```text
.
├── contracts/
│   └── AssetRegistry.sol       # Smart contract Solidity (R1-R9)
├── scripts/
│   ├── setup-demo.js           # Wdrożenie kontraktu, generowanie/zasilenie Alice/Bob/Charlie, zapis .env
│   └── verify.js               # Niezależna weryfikacja przez RPC_SECONDARY (Test T10)
├── test/
│   └── AssetRegistry.test.js   # Lokalne testy jednostkowe Hardhat
├── frontend/                   # Aplikacja React + Vite + TypeScript + ethers.js v6
├── .env.example                # Szablon zmiennych środowiskowych
├── hardhat.config.js           # Konfiguracja Hardhat dla Sepolia (Chain ID: 11155111)
└── README.md
```

---

## Instrukcja uruchomienia krok po kroku

### 1. Wymagania wstępne

- Node.js v20+ (lub v22/v24) oraz npm.
- Dwa niezależne endpointy RPC dla sieci **Ethereum Sepolia** (Chain ID `11155111`), najlepiej od dwóch różnych dostawców (np. **Alchemy** jako `RPC_PRIMARY` i **Infura** lub **QuickNode** jako `RPC_SECONDARY`).
- Konto Ethereum (`DEPLOYER_PRIVATE_KEY`) zasilone testowym **Sepolia ETH** (zalecane minimum `0.05 ETH` z darmowego kranu, np. Alchemy Sepolia Faucet lub Google Cloud Web3 Faucet).

### 2. Instalacja zależności

```bash
npm install
npm --prefix frontend install
```

### 3. Konfiguracja `.env`

Skopiuj plik `.env.example` do `.env` w folderze głównym i uzupełnij dane:

```bash
cp .env.example .env
```

Uzupełnij w `.env`:
- `DEPLOYER_PRIVATE_KEY` — klucz prywatny konta Admina (z `0x...`) posiadającego Sepolia ETH.
- `RPC_PRIMARY` — adres pierwszego endpointu RPC Sepolia (np. Alchemy).
- `RPC_SECONDARY` — adres drugiego, niezależnego endpointu RPC Sepolia (np. Infura).

### 4. Kompilacja kontraktu i lokalne testy jednostkowe

```bash
npm run compile
npm test
```

### 5. Wdrożenie świeżego kontraktu i przygotowanie użytkowników (przed prezentacją)

Uruchom skrypt przygotowawczy:

```bash
npm run setup-demo
```

*(Opcjonalnie z flagą `--new-users`, jeśli chcesz wymusić wygenerowanie nowych adresów mimo istniejącego pliku `users.json`.)*

Skrypt automatycznie:
1. Wdraża świeżą instancję kontraktu `AssetRegistry` na sieć **Ethereum Sepolia** (czysty stan startowy).
2. Zapisuje adres kontraktu (`CONTRACT_ADDRESS`) oraz blok wdrożenia (`DEPLOY_BLOCK`) do `.env` i `frontend/.env` (`VITE_CONTRACT_ADDRESS`, `VITE_RPC_PRIMARY`, `VITE_RPC_SECONDARY`, `VITE_DEPLOY_BLOCK`).
3. Tworzy plik `users.json` w folderze głównym (lub wczytuje istniejący) z kluczami prywatnymi dla **Alice**, **Bob** i **Charlie**.
4. Wysyła po **0.005 ETH** z konta `DEPLOYER_PRIVATE_KEY` na adresy Alice, Bob i Charlie.

### 6. Uruchomienie frontendu

```bash
npm run frontend:dev
```

Otwórz aplikację w przeglądarce (domyślnie `http://localhost:5173`):
1. W **Panelu Użytkowników** kliknij **„Wczytaj klucze z pliku users.json”** i wskaż plik `users.json` wygenerowany w kroku 5.
2. W polu **„Klucz prywatny Admina”** wklej swój `DEPLOYER_PRIVATE_KEY` (zapisze się wyłącznie lokalnie w `localStorage` przeglądarki na potrzeby wykonywania operacji `ISSUE`).
3. Sprawdź, czy salda `Admin`, `Alice`, `Bob`, `Charlie` pokazują środki ETH.

---

## Scenariusz przejścia testów T1–T14 podczas prezentacji

> **Uwaga:** Podczas prezentacji każda operacja pokazuje wyraźny baner `SUCCESS` lub `REJECTED / FAILED` wraz z powodem i `txHash`.

### Poziom 3.0 (R1–R6)
- **T1 (Utworzenie aktywa)**: Wybierz rolę `Admin`. W sekcji **ISSUE** wpisz UUID `A1`, odbiorcę `Alice`, kliknij **„Wykonaj ISSUE”** → `SUCCESS`. W sekcji podglądu sprawdź `A1` (`owner = Alice`, `status = ACTIVE`).
- **T2 (Odczyt właściciela)**: W sekcji **Podgląd Stanu Aktywa** wpisz `A1` i kliknij **„Sprawdź stan i historię”** → jednoznacznie wskazuje `Alice`.
- **T3 (Transfer właściciela)**: Przełącz rolę na `Alice`. W sekcji **TRANSFER** wpisz `A1`, odbiorcę `Bob`, kliknij **„Wykonaj TRANSFER”** → `SUCCESS`. Odczyt `A1`: `owner = Bob`, `status = ACTIVE`.
- **T4 (Transfer przez innego użytkownika)**: Przełącz rolę na `Charlie`. W sekcji **TRANSFER** wpisz `A1`, odbiorcę `Charlie`, kliknij **„Wykonaj TRANSFER”** → `REJECTED / FAILED` (`Only current owner can transfer`). Odczyt `A1`: nadal `Bob`, `ACTIVE`.
- **T5 (Wykorzystanie)**: Przełącz rolę na `Bob`. W sekcji **REDEEM** wpisz `A1`, kliknij **„Wykonaj REDEEM”** → `SUCCESS`. Odczyt `A1`: `owner = Bob`, `status = REDEEMED`.
- **T6 (Ponowne wykorzystanie i transfer)**: Jako `Bob` spróbuj ponownie `REDEEM` na `A1` → `REJECTED / FAILED` (`Asset is already redeemed`). Następnie jako `Bob` spróbuj `TRANSFER` `A1` do `Charlie` → `REJECTED / FAILED` (`Cannot transfer redeemed asset`). Stan `A1` bez zmian (`Bob`, `REDEEMED`).

### Poziom 3.5 (R7–R8)
- **T7 (Autoryzacja kryptograficzna)**:
  1. Jako `Admin` wykonaj **ISSUE** dla `A2` → `Alice`.
  2. Kliknij **„Pokaż klucze w localStorage (Test T7)”** i wskaż, że klucze użytkowników są wyłącznie po stronie klienta, poza centralną bazą i bez dostępu backendu/administratora.
  3. W **Panelu Testów Niskopoziomowych → Test T7** wpisz `A2` i odbiorcę `Bob`:
     - Kliknij **„Wyślij transfer BEZ podpisu Alice”** → `REJECTED / FAILED` (węzeł odrzuca surową transakcję bez ważnego podpisu ECDSA).
     - Wybierz `Klucz Charlie` (lub `Bob`) i kliknij **„Wyślij transfer podpisany przez Charlie”** → `REJECTED / FAILED` (`Only current owner can transfer`).
     - Sprawdź stan `A2` → nadal `Alice`.
  4. W sekcji **Generator surowej transakcji (Raw TX hex)** wpisz `A2`, odbiorcę `Bob`, kliknij **„Generuj i podpisz Raw TX (kluczem Alice)”** (zachowując wygenerowany hex w polu tekstowym), następnie kliknij **„Wyślij ten sam Raw TX”** → `SUCCESS`, `A2` należy teraz do `Bob`.
- **T8 (Ponowne użycie autoryzacji)**:
  - Bez generowania nowego podpisu kliknij ponownie **„Wyślij ten sam Raw TX”** (wysyła identyczny hex z T7) → `REJECTED / FAILED` (konflikt `nonce` / `nonce too low` / `already known`). Stan `A2` nadal `Bob`.

### Poziom 4.0 (R9–R10)
- **T9 (Historia)**:
  1. Jako `Admin`: `ISSUE` `A3` → `Alice`.
  2. Jako `Alice`: `TRANSFER` `A3` → `Bob`.
  3. Jako `Bob`: `TRANSFER` `A3` → `Charlie`.
  4. Jako `Charlie`: `REDEEM` `A3`.
  5. W podglądzie `A3` pokaż tabelę chronologicznej historii: zawiera wszystkie 4 operacje (`ISSUE`, `TRANSFER`, `TRANSFER`, `REDEEM`) we właściwej kolejności wraz z `from`, `to`, czasem i `txHash`. Końcowy stan: `Charlie`, `REDEEMED`.
- **T10 (Niezależna weryfikacja)**:
  - Zamknij okno przeglądarki z głównym frontendem.
  - W terminalu uruchom niezależny skrypt łączący się bezpośrednio z `RPC_SECONDARY`:
    ```bash
    node scripts/verify.js A3
    ```
  - Skrypt wypisze `Owner: ... (Charlie)`, `Status: REDEEMED`, pełną historię zdarzeń oraz numer najnowszego bloku z `RPC_SECONDARY`.

### Poziom 4.5 (R11–R12)
- **T11 (Replikacja stanu)**:
  1. Jako `Admin`: `ISSUE` `A4` → `Alice`.
  2. Jako `Alice`: `TRANSFER` `A4` → `Bob`.
  3. W podglądzie `A4` kliknij **„Porównaj RPC #1 i RPC #2 (T11)”** (możesz też otworzyć link do kontraktu w Etherscan Sepolia) — oba niezależne źródła pokazują `owner = Bob`, `status = ACTIVE`.
- **T12 (Awaria pojedynczego elementu i powrót do systemu)**:
  1. W nagłówku włącz przełącznik **„Symuluj awarię RPC #1 (R12)”** (aplikacja blokuje `RPC_PRIMARY` i przełącza się na `RPC_SECONDARY`).
  2. Jako `Bob` wykonaj **TRANSFER** `A4` → `Charlie` → `SUCCESS` (wysłane przez `RPC #2 Secondary`).
  3. Sprawdź stan `A4` przez niezależny skrypt `node scripts/verify.js A4` lub Etherscan → `Charlie`, `ACTIVE`.
  4. Wyłącz przełącznik awarii — `RPC #1` automatycznie odczytuje ten sam aktualny stan (`Charlie`, `ACTIVE`).

### Poziom 5.0 (R13–R14)
- **T13 (Konfliktujące operacje)**:
  1. Upewnij się, że przełącznik symulacji awarii RPC #1 jest **WYŁĄCZONY**.
  2. Jako `Admin` wykonaj **ISSUE** `A5` → `Alice`.
  3. W sekcji **Test T13 & T14: Generator konfliktu** wpisz `A5` i kliknij **„1. Podpisz lokalnie T1 (A5→Bob) i T2 (A5→Charlie) z tym samym nonce”** — obie operacje używają identycznego `nonce` konta Alice i są poprawnie podpisane przed wysłaniem.
  4. Kliknij **„2. Wyślij jednocześnie (Promise.all): T1→RPC #1, T2→RPC #2”**.
  5. Sieć Ethereum automatycznie zatwierdza w bloku dokładnie jedną z nich, a druga zostaje odrzucona/unieważniona bez ręcznej ingerencji administratora.
- **T14 (Partycjonowanie i zbieżność stanu)**:
  - Po zakończeniu i sfinalizowaniu operacji z T13 sprawdź tabelę **„Ostateczny stan odczytany niezależnie z RPC #1 i RPC #2 (Test T14)”** (możesz kliknąć **„Odśwież stan z obu RPC (T14)”** po kilkunastu sekundach, aby zobaczyć zaktualizowany numer bloku sfinalizowanego).
  - Oba niezależne źródła (`RPC_PRIMARY` i `RPC_SECONDARY`) wskazują identycznego właściciela `A5` (`Bob` albo `Charlie`) oraz zgodny numer bloku — brak stanu split-brain.
