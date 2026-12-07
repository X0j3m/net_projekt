# System Zarządzania Cyfrowymi Aktywami (Ścieżka B — Ethereum Sepolia)

Kompletny system zarządzania cyfrowymi aktywami (np. biletami na wydarzenia) spełniający wszystkie wymagania **R1–R14** (poziom **5.0**) w oparciu o publiczny blockchain **Ethereum Sepolia (Chain ID: `11155111`)**.

---

## Architektura i podział odpowiedzialności (Ścieżka B)

- **Smart Contract ([contracts/AssetRegistry.sol](contracts/AssetRegistry.sol))**:
  - Przechowuje kanoniczny stan aktywów (`uuid`, `owner`, `status: ACTIVE | REDEEMED`).
  - Wymusza reguły uprawnień: `issue()` tylko dla `admin` (deployer), `transfer()` i `redeem()` wyłącznie dla aktualnego `owner` oraz gdy `status == ACTIVE`.
  - Przechowuje **pełną chronologiczną historię operacji** każdego aktywa (`getHistory(uuid)`: `opId`, typ, `from`, `to`, blok, czas) — odczyt jednym wywołaniem, niezależnie od liczby bloków od wdrożenia (R9).
  - Emituje zdarzenia (`AssetIssued`, `AssetTransferred`, `AssetRedeemed`) z indeksowanym `uuid` — pozwalają dołączyć `txHash` do każdej operacji.
- **Aplikacja webowa (`frontend/`, React + Vite + TypeScript + ethers.js v6)**:
  - **Zero centralnej bazy danych (R11)** — cały stan oraz historia operacji są czytane bezpośrednio z kontraktu przez RPC.
  - **Klucze po stronie użytkownika (R7)** — każdy użytkownik sam generuje swój klucz (`node scripts/keygen.js <imię>` → `keys/<imię>.json`) i wczytuje go w przeglądarce. Skrypt administratora zna wyłącznie **adresy** (`addresses.json`), nigdy klucze prywatne.
  - **Odporność na awarię RPC (R12)** — aplikacja przed każdą operacją sprawdza dostępność `RPC_PRIMARY`; gdy nie odpowiada, **automatycznie** przełącza się na `RPC_SECONDARY` (aktywny punkt dostępu widać w nagłówku). Przełącznik *„Symuluj awarię RPC #1”* pozwala wymusić tę sytuację na prezentacji.
  - **Ochrona przed replay (R8)** — ponowne przesłanie tej samej podpisanej transakcji jest wykrywane (zużyty `nonce` / istniejący `txHash`) i zawsze kończy się `REJECTED`.
  - **Panel testów niskopoziomowych (T7, T8, T13, T14)** — wysyłka transakcji bez podpisu/z cudzym podpisem, generator i ponowna wysyłka surowego `Raw TX hex` (replay), generator konfliktu dwóch transakcji z tym samym `nonce` wysyłanych równolegle (`Promise.all`) przez `RPC_PRIMARY` i `RPC_SECONDARY`.
- **Niezależny skrypt weryfikujący ([scripts/verify.js](scripts/verify.js))**:
  - Łączy się bezpośrednio z wybranym RPC (domyślnie `RPC_SECONDARY`, opcja `--rpc primary|secondary|<url>`) bez udziału frontendu i odczytuje właściciela, status (najnowszy oraz w bloku **sfinalizowanym**), pełną historię operacji oraz numer i hash bloku sfinalizowanego (T10, T12, T14).
- **Warstwa infrastruktury (Ethereum Sepolia)**:
  - Zapewnia replikację stanu między niezależnymi dostawcami RPC (R11), deterministyczne rozstrzyganie konfliktujących operacji o tym samym `nonce` (R13) oraz zbieżność do jednego kanonicznego stanu po finalizacji bloku (R14).

### Co realizuje nasz kod, a co infrastruktura blockchaina

| Wymaganie | Realizuje nasz kod | Zapewnia sieć Ethereum (Sepolia) |
|---|---|---|
| R1–R6 (issue / transfer / redeem, odrzucanie niedozwolonych operacji) | Reguły w kontrakcie `AssetRegistry.sol` | Wykonanie kontraktu |
| R7 (autoryzacja kluczem prywatnym) | Klucze generowane przez użytkowników (`keygen.js`), podpis w przeglądarce, kontrakt sprawdza `msg.sender == owner` | Weryfikacja podpisu ECDSA transakcji, odzyskanie `msg.sender` |
| R8 (jednorazowość operacji) | Wykrywanie ponownego przesłania w UI (`detectReplay`) | `nonce` konta — ta sama transakcja nie może zostać wykonana drugi raz |
| R9 (historia) | Zapis historii w kontrakcie (`getHistory`), unikalne `opId` | Trwałość danych |
| R10 (niezależna weryfikacja) | Skrypt `scripts/verify.js` | Publiczny stan dostępny przez dowolny węzeł / explorer |
| R11 (replikacja) | Brak lokalnej bazy — stan czytany tylko z łańcucha | Replikacja stanu na wszystkich węzłach sieci |
| R12 (awaria elementu) | Automatyczny failover RPC #1 → RPC #2 | Niezależni dostawcy RPC tej samej sieci |
| R13 (konflikty) | Generator dwóch transakcji z tym samym `nonce` | Do bloku trafia dokładnie jedna transakcja o danym `nonce` |
| R14 (zbieżność) | Odczyt stanu w bloku `finalized` z dwóch źródeł | Konsensus i finalność (Casper FFG, ok. 13–15 min) |

---

## Struktura projektu

```text
.
├── contracts/
│   └── AssetRegistry.sol       # Smart contract Solidity (R1-R9)
├── scripts/
│   ├── keygen.js               # Generowanie klucza przez użytkownika: keys/<imię>.json + adres w addresses.json
│   ├── setup-demo.js           # Wdrożenie kontraktu, zasilenie adresów Alice/Bob/Charlie, zapis .env
│   └── verify.js               # Niezależna weryfikacja przez wybrane RPC (T10, T12, T14)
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
- Konto Ethereum (`DEPLOYER_PRIVATE_KEY`) zasilone testowym **Sepolia ETH** (zalecane minimum `0.1 ETH` z darmowego kranu, np. Google Cloud Web3 Faucet; kran Alchemy wymaga salda na mainnecie). Każdy użytkownik dostaje domyślnie `0.02 ETH` (`FUNDING_ETH` w `.env`).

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

### 5. Klucze użytkowników (jednorazowo, każdy użytkownik sam)

Każdy użytkownik generuje **własny** klucz (administrator tego nie robi):

```bash
node scripts/keygen.js alice      # lub: npm run keygen -- alice
node scripts/keygen.js bob
node scripts/keygen.js charlie
```

Każde wywołanie tworzy:
- `keys/<imię>.json` — klucz prywatny użytkownika (tylko dla niego, poza repozytorium),
- wpis w `addresses.json` — wyłącznie **publiczny adres**, jedyne co czyta skrypt administratora.

Skrypt nie nadpisze istniejącego klucza (chyba że z `--force`), żeby nie stracić środków na starym adresie.

### 6. Wdrożenie świeżego kontraktu i zasilenie kont (przed prezentacją)

```bash
npm run setup-demo
```

Skrypt automatycznie:
1. Wdraża świeżą instancję kontraktu `AssetRegistry` na sieć **Ethereum Sepolia** (czysty stan startowy).
2. Zapisuje adres kontraktu (`CONTRACT_ADDRESS`) oraz blok wdrożenia (`DEPLOY_BLOCK`) do `.env` i `frontend/.env`.
3. Czyta **adresy** Alice, Bob i Charlie z `addresses.json` (nie zna ich kluczy prywatnych).
4. Doładowuje każde konto do `FUNDING_ETH` (domyślnie `0.02 ETH`) — wysyła tylko brakującą różnicę.

### 7. Uruchomienie frontendu

```bash
npm run frontend:dev
```

Otwórz aplikację w przeglądarce (domyślnie `http://localhost:5173`):
1. W **Panelu Użytkowników** kliknij **„Wczytaj klucz użytkownika”** i wskaż pliki `keys/alice.json`, `keys/bob.json`, `keys/charlie.json` (można zaznaczyć kilka naraz).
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
  2. Pokaż plik `keys/alice.json` wygenerowany przez Alice (`keygen.js`) oraz `addresses.json` — jedyne, co zna skrypt administratora, to adres. Kliknij **„Pokaż klucze w localStorage (Test T7)”**: klucz jest tylko po stronie klienta, brak backendu i centralnej bazy; podpis ECDSA wykonuje przeglądarka, a kontrakt sprawdza `msg.sender`.
  3. W **Panelu Testów Niskopoziomowych → Test T7** wpisz `A2` i odbiorcę `Bob`:
     - Kliknij **„Wyślij transfer BEZ podpisu Alice”** → `REJECTED / FAILED` (węzeł odrzuca surową transakcję bez ważnego podpisu ECDSA).
     - Wybierz `Klucz Charlie` (lub `Bob`) i kliknij **„Wyślij transfer podpisany przez Charlie”** → `REJECTED / FAILED` (`Only current owner can transfer`).
     - Sprawdź stan `A2` → nadal `Alice`.
  4. W sekcji **Generator surowej transakcji (Raw TX hex)** wpisz `A2`, odbiorcę `Bob`, kliknij **„Generuj i podpisz Raw TX (kluczem Alice)”** (zachowując wygenerowany hex w polu tekstowym), następnie kliknij **„Wyślij ten sam Raw TX”** → `SUCCESS`, `A2` należy teraz do `Bob`.
     - Limit gazu podpisywanej transakcji jest **szacowany przez węzeł RPC** (+30% zapasu). Sepolia po forku Glamsterdam (EIP-8037) liczy zapis nowych slotów pamięci znacznie drożej niż lokalny Hardhat, więc sztywny limit gazu kończył się `out of gas`. Jeśli Alice nie jest właścicielem aktywa, podpis nie zostanie nawet utworzony (błąd kontraktu, np. `Only current owner can transfer`).
     - Używaj aktywów zgodnie ze scenariuszem: `A2` dla T7/T8, `A5` dla T13/T14.
- **T8 (Ponowne użycie autoryzacji)**:
  - Bez generowania nowego podpisu kliknij ponownie **„Wyślij ten sam Raw TX”** (wysyła identyczny hex z T7) → `REJECTED / FAILED` („Ta sama podpisana operacja … została już wykonana w bloku #…, nonce zużyty”). Aplikacja wykrywa replay przed wysłaniem, więc wynik jest jednoznaczny niezależnie od dostawcy RPC. Stan `A2` nadal `Bob`.

### Poziom 4.0 (R9–R10)
- **T9 (Historia)**:
  1. Jako `Admin`: `ISSUE` `A3` → `Alice`.
  2. Jako `Alice`: `TRANSFER` `A3` → `Bob`.
  3. Jako `Bob`: `TRANSFER` `A3` → `Charlie`.
  4. Jako `Charlie`: `REDEEM` `A3`.
  5. W podglądzie `A3` pokaż tabelę chronologicznej historii (odczyt `getHistory` z kontraktu): zawiera wszystkie 4 operacje (`ISSUE`, `TRANSFER`, `TRANSFER`, `REDEEM`) we właściwej kolejności wraz z `from`, `to`, blokiem, czasem, unikalnym `opId` i `txHash`. Końcowy stan: `Charlie`, `REDEEMED`.
- **T10 (Niezależna weryfikacja)**:
  - Zamknij okno przeglądarki z głównym frontendem.
  - W terminalu uruchom niezależny skrypt łączący się bezpośrednio z `RPC_SECONDARY`:
    ```bash
    node scripts/verify.js A3
    ```
  - Skrypt wypisze `Owner: ... (Charlie)`, `Status: REDEEMED`, pełną historię operacji oraz numer najnowszego i sfinalizowanego bloku z `RPC_SECONDARY`.

### Poziom 4.5 (R11–R12)
- **T11 (Replikacja stanu)**:
  1. Jako `Admin`: `ISSUE` `A4` → `Alice`.
  2. Jako `Alice`: `TRANSFER` `A4` → `Bob`.
  3. W podglądzie `A4` kliknij **„Porównaj RPC #1 i RPC #2 (T11)”** (możesz też otworzyć link do kontraktu w Etherscan Sepolia) — oba niezależne źródła pokazują `owner = Bob`, `status = ACTIVE`.
- **T12 (Awaria pojedynczego elementu i powrót do systemu)**:
  1. W nagłówku włącz przełącznik **„Symuluj awarię RPC #1 (R12)”** — albo faktycznie „wyłącz” RPC #1, np. wpisując błędny adres w **Konfiguracja RPC**. Aplikacja automatycznie przełącza się na `RPC_SECONDARY` (nagłówek: *Aktywny punkt dostępu: RPC #2*).
  2. Jako `Bob` wykonaj **TRANSFER** `A4` → `Charlie` → `SUCCESS` (wysłane przez `RPC #2`).
  3. Potwierdź stan `A4` przez **inne** niezależne źródło niż RPC #2: link do kontraktu w Etherscan Sepolia albo trzeci, publiczny RPC:
     ```bash
     node scripts/verify.js A4 --rpc https://ethereum-sepolia-rpc.publicnode.com
     ```
     → `Charlie`, `ACTIVE`.
  4. Wyłącz symulację awarii — `RPC #1` odczytuje ten sam aktualny stan (`Charlie`, `ACTIVE`).

### Poziom 5.0 (R13–R14)
- **T13 (Konfliktujące operacje)**:
  1. Upewnij się, że przełącznik symulacji awarii RPC #1 jest **WYŁĄCZONY**.
  2. Jako `Admin` wykonaj **ISSUE** `A5` → `Alice`.
  3. W sekcji **Test T13 & T14: Generator konfliktu** wpisz `A5` i kliknij **„1. Podpisz lokalnie T1 (A5→Bob) i T2 (A5→Charlie) z tym samym nonce”** — obie operacje używają identycznego `nonce` konta Alice i są poprawnie podpisane przed wysłaniem.
  4. Kliknij **„2. Wyślij jednocześnie (Promise.all): T1→RPC #1, T2→RPC #2”**.
  5. Sieć Ethereum automatycznie zatwierdza w bloku dokładnie jedną z nich, a druga zostaje odrzucona/unieważniona bez ręcznej ingerencji administratora.
- **T14 (Partycjonowanie i zbieżność stanu)**:
  - **Finalizacja bloku na Sepolii trwa ok. 13–15 minut** (2 epoki). Tabela T14 odświeża się automatycznie co 30 s (można też kliknąć **„Odśwież stan z obu RPC (T14)”**). Warto zaplanować ten czas w prezentacji.
  - Tabela pokazuje dla obu niezależnych źródeł (`RPC_PRIMARY`, `RPC_SECONDARY`): numer i **hash bloku sfinalizowanego** oraz **stan `A5` odczytany w tym bloku**.
  - Gdy blok z zatwierdzoną operacją jest sfinalizowany na obu źródłach i oba wskazują tego samego właściciela, pojawia się zielony komunikat **„T14: stan kanoniczny SFINALIZOWANY”** — brak stanu split-brain.
  - Dodatkowo (CLI): `node scripts/verify.js A5 --rpc primary` oraz `node scripts/verify.js A5 --rpc secondary` — sekcja `(finalized)` i `Finalized Block` z hashem.
