---
title: "Il fiume torna in città"
font: "Inter"
color_background: #f5f1e6
color_foreground: #1c2b2a
color_accent: #0b6b68
color_dark_foreground: #55625d
color_green: #3c7a38
color_red: #b23a28
color_yellow: #a96f0c
color_magenta: #7d4a78
color_cyan: #2a6f97
---

# Il fiume torna in città

Tre anni di lavori al Parco Fiumelento, un luogo inventato.

<!-- Benvenuti. Parco, numeri e persone di questa presentazione sono inventati: servono a mostrare che cosa si può fare. -->

<!-- differen-live:marchio {"id":"fiumelento"} -->

---

## Volevamo tre cose, in quest'ordine

<!-- differen-live:passi {} -->

- Acqua pulita, prima di tutto il resto
- Un percorso che si fa a piedi, con il passeggino o in carrozzina
- Un parco che si mantiene con le proprie entrate

<!-- Una voce alla volta. Sull'ultima fermarsi: è la domanda che fanno tutti. -->

---

## Cinque luoghi lungo il fiume

<!-- differen-live:tela {"id":"parco","sfondo":true} -->

```svg
<svg viewBox="0 0 1600 900">
  <title>Mappa del parco: ponte, mulino, zona umida, spiaggia, officina</title>
  <g fill="none" stroke="var(--dark-foreground)" stroke-width="1.5" opacity="0.3">
    <path d="M-20 700C240 640 300 800 520 840S900 860 1100 920"/>
    <path d="M-20 760C200 720 280 850 460 900"/>
    <path d="M900 -20C1000 80 1180 60 1300 130S1520 180 1640 150"/>
    <path d="M1000 -20C1080 40 1200 20 1320 80S1540 120 1640 95"/>
    <path d="M1140 -20C1200 10 1260 0 1350 30S1540 60 1640 45"/>
  </g>
  <g fill="var(--green)" opacity="0.16">
    <path d="M560 90C660 20 860 60 940 130S1120 260 1040 350 760 400 660 330 470 160 560 90Z"/>
    <path d="M60 560C160 500 300 560 340 650S260 830 140 820 -30 620 60 560Z"/>
    <path d="M1260 640C1380 580 1560 620 1600 720S1480 880 1360 850 1160 700 1260 640Z"/>
  </g>
  <path d="M-40 300C260 230 380 560 720 520S1180 380 1640 640" fill="none" stroke="var(--cyan)" stroke-width="86" stroke-linecap="round" opacity="0.24"/>
  <path d="M-40 300C260 230 380 560 720 520S1180 380 1640 640" fill="none" stroke="var(--cyan)" stroke-width="46" stroke-linecap="round" opacity="0.4"/>
  <g fill="none" stroke="var(--cyan)" stroke-width="4" stroke-linecap="round" opacity="0.55">
    <path d="M330 372q24-12 46 8t44 10M880 506q26-14 52-6t48-6M1330 500q24 0 44 18t42 14"/>
  </g>
  <g fill="var(--accent)" text-anchor="middle" font-size="34" font-weight="700">
    <circle cx="256" cy="300" r="14"/><text x="256" y="356">Ponte vecchio</text>
    <circle cx="592" cy="600" r="14"/><text x="592" y="656">Mulino</text>
    <circle cx="896" cy="276" r="14"/><text x="896" y="332">Zona umida</text>
    <circle cx="1088" cy="654" r="14"/><text x="1088" y="710">Spiaggia</text>
    <circle cx="1360" cy="348" r="14"/><text x="1360" y="404">Officina</text>
  </g>
</svg>
```

<!-- Prima la mappa intera, senza fretta. Poi si entra, seguendo la corrente. Se qualcuno chiede di un luogo, ci si va direttamente e si torna al filo. -->

---

## Il ponte regge altri cinquant'anni

<!-- differen-live:luogo {"tela":"parco","x":6,"y":24,"l":20} -->

Abbiamo rifatto l'appoggio, non la forma: da fuori è lo stesso ponte.

```svg
<svg viewBox="0 0 800 500">
  <title>Sezione del ponte: arco in pietra e nuovo appoggio</title>
  <path d="M20 170H780V215H700C660 215 640 330 560 330H540C520 200 280 200 260 330H240C160 330 140 215 100 215H20Z" fill="var(--foreground)" opacity="0.85"/>
  <path d="M20 150H780" stroke="var(--foreground)" stroke-width="8"/>
  <path d="M0 365q50-22 100 0t100 0 100 0 100 0 100 0 100 0 100 0 100 0" fill="none" stroke="var(--cyan)" stroke-width="10"/>
  <path d="M210 330H290V430H210ZM510 330H590V430H510Z" fill="var(--accent)"/>
  <g font-size="30" font-weight="600" fill="var(--accent)" text-anchor="middle"><text x="400" y="485">nuovo appoggio</text></g>
  <path d="M250 440V475H280M550 440V475H520" fill="none" stroke="var(--accent)" stroke-width="4"/>
  <g font-size="30" fill="var(--dark-foreground)" text-anchor="middle"><text x="400" y="120">arco del 1887, intatto</text></g>
</svg>
```

<!-- Fonte: relazione di collaudo d'esempio. Dire a voce che il ponte è stato chiuso solo d'inverno. -->

---

## Il mulino è la porta più usata

<!-- differen-live:luogo {"tela":"parco","x":27,"y":60,"l":20} -->

<!-- differen-live:barre {"fonte":"conteggio ai varchi, dati d'esempio","letto":"2026-11-30","unita":"visite nel 2026","evidenza":"Mulino"} -->

| Ingresso | Visite |
| --- | ---: |
| Mulino | 48.200 |
| Ponte vecchio | 31.700 |
| Spiaggia | 22.400 |
| Officina | 9.100 |

<!-- Per questo il chiosco sta qui e non alla spiaggia. -->

---

## L'acqua è tornata balneabile a giugno

<!-- differen-live:luogo {"tela":"parco","x":46,"y":20,"l":20} -->

<!-- differen-live:linea {"fonte":"campionamenti mensili, dati d'esempio","letto":"2026-10-05","unita":"indice di qualità, da 0 a 100"} -->

| Mese | Zona umida | A monte |
| --- | ---: | ---: |
| Gen | 41 | 44 |
| Feb | 43 | 43 |
| Mar | 52 | 45 |
| Apr | 61 | 44 |
| Mag | 68 | 47 |
| Giu | 76 | 46 |
| Lug | 79 | 45 |
| Ago | 77 | 43 |
| Set | 82 | 46 |

<!-- La soglia è 75. A monte non cambia nulla: il merito è delle canne, non della pioggia. -->

---

## La spiaggia apre in primavera

<!-- differen-live:luogo {"tela":"parco","x":58,"y":66,"l":20} -->

<!-- differen-live:tappe {"fonte":"piano dei lavori d'esempio","letto":"2026-12-01"} -->

| Tappa | Quando | Stato |
| --- | --- | --- |
| Bonifica della riva | marzo 2026 | fatto |
| Passerella accessibile | ottobre 2026 | fatto |
| Docce e ombra | gennaio 2027 | in corso |
| Apertura | aprile 2027 | previsto |

<!-- Le docce sono in ritardo di due settimane, l'apertura no. -->

---

## I sensori li legge chiunque

<!-- differen-live:luogo {"tela":"parco","x":75,"y":28,"l":20} -->

```python
# Ultima lettura di ogni stazione, in chiaro
for stazione in leggi("https://dati.example.org/fiume"):
    if stazione.ossigeno < 6:
        avvisa("officina", stazione.nome)
    print(stazione.nome, stazione.ossigeno)
```

<!-- L'officina è gestita da volontari. Il codice sta in una pagina: è voluto. -->

---

## Oggi il parco sta così

<!-- differen-live:sinottico {"fonte":"registro del parco, dati d'esempio","letto":"2026-12-20T09:00"} -->

| Voce | Valore | Stato | Andamento |
| --- | ---: | --- | --- |
| Qualità dell'acqua | 82 su 100 | in linea | 52 61 68 76 79 77 82 |
| Visite del mese | 7.350 | in linea | 5100 5600 6900 9800 8200 7350 |
| Volontari attivi | 64 | in linea | 40 44 51 58 61 64 |
| Panchine da riparare | 11 | attenzione | 3 4 6 7 9 11 |
| Livello del fiume | 1,8 m | in linea | 1,2 1,4 1,3 1,6 1,9 1,8 |
| Pompa di riserva | ferma | critico | |

<!-- Partire dal rosso: la pompa di riserva arriva a gennaio, fino ad allora c'è quella a noleggio. -->

---

## Il parco copre quasi tutti i suoi costi

<!-- differen-live:numeri {"fonte":"bilancio d'esempio 2026","letto":"2026-12-15"} -->

| Voce | Valore | Nota |
| --- | ---: | --- |
| dei costi coperti da entrate proprie | 87% | erano 31% nel 2023 |
| visite in un anno | 111.400 | ingresso gratuito |
| specie di uccelli contate | 58 | 22 prima dei lavori |

<!-- Il numero che conta è il primo. Il resto lo spiega. -->

---

## Quanto costa tenerlo aperto

| Voce | 2025 | 2026 |
| :--- | ---: | ---: |
| Manutenzione del verde | € 62.000 | € 58.500 |
| Energia e pompe | € 21.400 | € 14.900 |
| Personale | € 74.000 | € 76.200 |
| **Totale** | **€ 157.400** | **€ 149.600** |

<!-- Fonte: bilancio d'esempio 2026. L'energia scende perché le pompe girano di notte. -->

---

## Il prossimo passo è l'altra riva

![span overlay=0.3](alba-sul-fiume.svg)

<!-- Lasciare l'immagine qualche secondo prima di parlare. -->

---

> Un parco non si inaugura. Si abita.

<!-- Frase del gruppo dei volontari, inventata come il resto. -->

---

# Che cosa volete sapere?

Scrivete la domanda dal telefono: rispondiamo adesso.

<!-- Aprire il pannello delle domande. -->
