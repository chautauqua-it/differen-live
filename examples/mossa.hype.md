---
title: "Un albero in sei mosse"
color_background: #f6f4ec
color_foreground: #1d2b26
color_accent: #1f7a5c
color_dark_foreground: #55625d
color_green: #2f7432
color_red: #b3261e
color_yellow: #8f5f00
color_magenta: #7b3f8c
color_cyan: #1f6a86
---

# Un albero in sei mosse

Come una slide diventa la successiva, senza saltare.

<!-- Esempio di formato: premi Avanti e guarda che cosa resta. -->

---

## Si parte da un seme

```svg
<svg viewBox="0 0 1600 700" xmlns="http://www.w3.org/2000/svg"><title>Un seme sottoterra</title>
<rect id="terra" x="100" y="480" width="1400" height="16" fill="#8f5f00"/>
<circle id="chioma" cx="800" cy="580" r="26" fill="#1f7a5c"/>
<circle id="sole" cx="250" cy="150" r="50" fill="#e0a92e"/>
</svg>
```

---

## Poi il seme esce

<!-- differen-live:mossa {} -->

```svg
<svg viewBox="0 0 1600 700" xmlns="http://www.w3.org/2000/svg"><title>Un albero al sole</title>
<rect id="tronco" x="776" y="330" width="48" height="300" fill="#6b4a1c"/>
<rect id="terra" x="100" y="620" width="1400" height="16" fill="#8f5f00"/>
<circle id="chioma" cx="800" cy="230" r="190" fill="#1f7a5c"/>
<circle id="sole" cx="1330" cy="150" r="90" fill="#e0a92e"/>
</svg>
```

---

## Che cosa serve

- Tempo
- Luce
- Acqua

---

## Che cosa serve, in ordine

<!-- differen-live:mossa {} -->

- Acqua
- Luce
- Tempo
- E qualcuno che se ne ricordi

---

## Contare le foglie

```python
def conta(albero):
    totale = 0
    for ramo in albero:
        for foglia in ramo:
            totale += 1
    return totale
```

---

## Contare le foglie

<!-- differen-live:mossa {} -->

<!-- differen-live:righe {"passi": ["2-3", "4"]} -->

```python
def conta(albero):
    if not albero:
        return 0
    totale = sum(len(ramo) for ramo in albero)
    return totale
```
