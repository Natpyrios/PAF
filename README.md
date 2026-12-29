# PAF

Mała strona do oceniania filmów i seriali oglądanych ze znajomymi.

## Dodawanie wpisów

Wszystko siedzi w [arkuszu Google](https://docs.google.com/spreadsheets/d/1CuHfluEd-9hVun6ANAeK41lNx949Aa_j0YVzWbgGIY8/edit). Wypełnij wiersz:

| kolumna       | co tam wpisać |
|---------------|---------------|
| **B — Dysk**   | `Bajki i Anime` lub `Filmy i Seriale` |
| **D — Seria**  | nazwa folderu na dysku |
| **E — Nazwa**  | tytuł bez roku |
| **F — Rok**    | `2024` lub zakres `2003-2004` |
| **G — Odc**    | liczba odcinków |
| **H — Język**  | flaga + ścieżka, np. `🇬🇧 Angielski - PL Lektor` |
| **J — Długość**| czas trwania `1:55:25` |
| **K — Jakość** | `480p` / `720p` / `1080p` |
| **L — Typ**    | `.mp4` / `.mkv` |
| **M — GB**     | rozmiar pliku, np. `3,98` |
| **O — Ocena**  | `0`–`5` (puste = "Brak") |
| **P — wiek**   | `7+`, `12+`, `16+`, `18+`, `3+` lub puste |
| **Q — Tagi**   | po przecinku, np. `Dramat, Historyczny` |
| **R — Rodzaj** | `Film` / `Serial` / `Anime` / `Dokument` / `Stream` |
| **S — Opis**   | dłuższy opis pokazywany po kliknięciu kafelka |
| **T — obrazek** | nazwa pliku okładki **bez rozszerzenia**, np. `Gladiator 2000` → `cover/Gladiator 2000.jpg` |

Kliknij **"Pobierz dane"** w panelu filtrów żeby od razu zaciągnąć zmiany. Kolejność wierszy w arkuszu = kolejność wyświetlania.

## Okładki

Reguła jest jedna: okładka wpisu to plik `cover/<obrazek>.jpg`, gdzie `<obrazek>` to wartość z kolumny **T — obrazek**. Strona nie zgaduje żadnych wariantów nazwy — plik musi nazywać się dokładnie tak, jak wpisano w arkuszu (łącznie z wielkością liter), i mieć rozszerzenie `.jpg`.

Przykład: w kolumnie `obrazek` wpisz `Asterix i Obelix - Imperium Smoka`, a okładkę zapisz jako `cover/Asterix i Obelix - Imperium Smoka.jpg`.

- Spacje i polskie znaki w nazwie są w porządku.
- Nie wolno używać znaków, których Windows nie dopuszcza w nazwach plików: `< > : " / \ | ? *` (ani nowej linii w komórce). Jeśli taki znak trafi do kolumny `obrazek`, na kafelku pojawi się czerwony alert z listą błędnych znaków.
- Dwa wpisy o tej samej nazwie (np. dwa filmy `Gladiator`) po prostu dostają różne wartości w `obrazek`: `Gladiator 2000` i `Gladiator 2024`.
- Pusta komórka albo brak pliku = wyświetli się `cover/placeholder.jpg`.
