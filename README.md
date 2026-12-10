# The Chirp Game

Gioco bilingue sulle onde gravitazionali per una classe di scuola primaria. Scegli una coppia di oggetti, ascolta il suo chirp e prova a rifarlo con la voce. Lo spettrogramma della voce appare in diretta. Al termine, il riferimento e la voce sono affiancati e il gioco mostra una percentuale di somiglianza.

## Avvio offline

Dalla cartella del progetto, esegui questi comandi.

    python3 build.py
    python3 -m http.server 8000 --bind 127.0.0.1 --directory dist

Apri [The Chirp Game sul portatile](http://127.0.0.1:8000/) e autorizza il microfono quando premi REC. Usa lo stesso indirizzo per ritrovare la partita. Anche su GitHub Pages, dopo una prima visita connessa e il caricamento della cache del browser, l’app può riaprirsi offline.

## Pubblicazione su GitHub Pages

Crea un repository GitHub vuoto e usa la cartella di The Chirp Game come radice del repository. In **Settings → Pages → Build and deployment**, seleziona **GitHub Actions**. Imposta origin sull’URL del repository e fai il push del ramo main.

    git remote add origin https://github.com/NOME/REPOSITORY.git
    git push -u origin main

Il workflow esegue i controlli, prepara dist e pubblica su Pages. Al termine, il job deploy mostra l’indirizzo della pagina. Vedi la [documentazione di GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

## Modello e dati

Il generatore usa l’evoluzione di frequenza dell’inspiral al primo ordine e un cutoff approssimato per masse senza spin. Il browser comprime durata e frequenze per la voce. La soglia di 2,5 M☉ è una convenzione del gioco. Il punteggio valuta l’ascesa e la forma della traccia vocale con tolleranza per registro e velocità. Il grafico dal vivo usa una FFT con asse di frequenza logaritmico. [Modello di riferimento LIGO e Virgo](https://dcc.ligo.org/public/0126/P1600161/016/BBHBasicsANDPFullAuth.pdf#page=4).

Il browser salva evento, nomi brevi, punteggi e lingua in locale. «Nuova sessione» azzera evento e classifica. L’audio viene elaborato in memoria sul dispositivo.

Per verificare il codice, usa Node.js.

    node --test
