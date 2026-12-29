---
title: "Il piccolo laboratorio di quartiere"
font: "Inter"
color_background: #f7f7f4
color_foreground: #1b1b1b
color_accent: #2a6f97
color_dark_foreground: #55625d
color_green: #3c7a38
color_red: #b23a28
color_yellow: #a96f0c
color_magenta: #7d4a78
color_cyan: #2a6f97
---

# Il piccolo laboratorio di quartiere

Un progetto inventato, per mostrare il volo di «mossa».

<!-- Esempio di formato: progetto e numeri sono inventati. -->

---

## Come è nato

![fit](banco.png)

Un banco di lavoro, due stampanti e molta pazienza.

---

## Come è nato

<!-- differen-live:mossa {} -->

![fit](banco.png)

Due anni dopo: stesso banco, è cresciuto tutto intorno. Il titolo resta fermo,
l'immagine vola dalla sua vecchia misura alla nuova, il nuovo paragrafo entra
in dissolvenza.

---

## Chi lo usa oggi

Un posto che si è riempito da solo, con il passaparola.

---

## Chi lo usa oggi

<!-- differen-live:mossa {} -->

- Scuole del quartiere
- Un gruppo di pensionati che ripara biciclette
- Due classi di ragazzi che imparano a saldare

Il titolo, uguale, vola nella sua posizione; l'elenco, nuovo, entra in
dissolvenza.

---

## La funzione che conta i pezzi

```python
def conta_pezzi(magazzino):
    totale = 0
    for pezzo in magazzino:
        totale += 1
    return totale
```

---

## La funzione che conta i pezzi, più chiara

<!-- differen-live:mossa {} -->

```python
def conta_pezzi(magazzino):
    totale = len(magazzino)
    return totale
```

Le righe `def` e `return` sono uguali: scivolano al loro posto. Le righe di
mezzo, diverse, entrano ed escono.

---

## Come si usa la funzione

<!-- differen-live:righe {"passi": ["1-2", "3", "4-5"]} -->

```python
def usa(magazzino):
    n = conta_pezzi(magazzino)
    if n == 0:
        print("Vuoto")
    return n
```

Passo 0: tutto il codice acceso. «Avanti»: prima le righe 1-2, poi la 3, poi
4-5; le altre si attenuano senza sparire.
