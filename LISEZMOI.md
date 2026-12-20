# My AI Avatar

[![Essayer en ligne](https://img.shields.io/badge/Essayer-dans_le_navigateur-6c5ce7?style=for-the-badge)](https://sebastienpaviot.github.io/MyAIAvatar/)
[![Licence : MIT](https://img.shields.io/badge/licence-MIT-2ea44f?style=for-the-badge)](LICENSE)

© 2026 Sébastien Paviot — code sous [licence MIT](LICENSE) ; Three.js et MediaPipe gardent leurs propres licences.

Créateur d'avatar 3D qui fonctionne **entièrement sur votre ordinateur**, dans le navigateur.
Aucune image ni aucun modèle n'est envoyé sur internet : tout est calculé localement
(MediaPipe en WebAssembly pour la détection, Three.js pour la 3D). L'interface est en anglais.

📖 L'histoire du projet, sur Medium (article en anglais) : [I built a 3D avatar that never leaves your computer](https://medium.com/@paviot.sebastien/i-built-a-3d-avatar-that-never-leaves-your-computer-240c70aecb7e)

![Démo : un avatar créé à partir d'une seule photo salue, danse et parle](docs/demo.gif)

*Le visage de cette démo est fictif : il a été généré avec Gemini, puis transformé en avatar par My AI Avatar.*

## Lancer

En ligne (GitHub Pages) : https://sebastienpaviot.github.io/MyAIAvatar/ — rien à installer, les calculs restent dans le navigateur.
La version en ligne compte les visites de façon anonyme avec [GoatCounter](https://www.goatcounter.com/) : ni cookie
ni donnée personnelle, seulement la visite elle-même. Vos photos, images de webcam et votre avatar ne sont jamais envoyés.
La version locale (`serveur.py`) ne compte rien.

En local :

1. Double-cliquez sur `lancer.bat` (Python 3 doit être installé).
2. Le navigateur s'ouvre sur http://localhost:8765. Utilisez Chrome ou Edge de préférence.
3. Pour arrêter : fermez la fenêtre noire du serveur.

Sans `lancer.bat` : `python serveur.py` dans ce dossier.
Ouvrir `index.html` en double-clic ne marche pas : les navigateurs exigent une adresse
`http://localhost` pour donner accès à la webcam et charger les modules.

## Utilisation

- **Scanner avec la webcam** : regardez la caméra, puis tournez la tête d'un côté, puis de
  l'autre. Chaque capture se déclenche seule quand la position est bonne. Les angles de côté
  peuvent être passés, mais ils améliorent la texture des joues.
- **Importer des photos** : une photo de face, plus une de chaque côté (environ 30°) si possible.
- **Animation** : Idle, Wave, Dance, ou **Webcam** (l'avatar imite votre tête, vos expressions,
  vos bras, l'orientation de vos mains et vos doigts en direct ; « Recenter head » si elle reste penchée).
- **Parole** (onglet « Speech ») : choisissez la langue (English, Español, Français, 中文) et Female / Male, tapez un
  texte puis « Speak » (ou Entrée). L'appli prend la meilleure voix de l'ordinateur pour ce choix (sinon une autre voix
  de la langue, plus grave ou plus aiguë) et les lèvres bougent en rythme (ouverture, lèvres arrondies ou étirées, dents, langue).
  Un message prévient si la voix est en ligne (le texte part chez le fournisseur) : pour rester 100 % local, ajoutez la
  voix dans Paramètres Windows › Heure et langue › Voix.
  « Lip-sync to my microphone » fait bouger les lèvres sur votre voix au micro (rien n'est enregistré ni envoyé).
- **Mains articulées** : cinq doigts à trois phalanges, main détendue au repos, ouverte pour saluer.
- **Couleurs et style** : peau, cheveux et haut sont détectés automatiquement ; tout est modifiable.
- **Coupe de cheveux** : après le scan, l'avatar reçoit la coupe repérée sur la photo (segmentation des cheveux),
  ou une coupe courte si rien n'est repéré. On la change dans la galerie « Haircut » de l'onglet « Design » : None (crâne nu,
  couleur de la peau), Buzz, Short, Medium, Long, Curly, Afro, Ponytail, avec ou sans frange (« Bangs »).
  La couleur détectée sur la photo est appliquée, et la coupe détectée est signalée par un point vert. Les cheveux sont des mèches 3D, et les longueurs restent tournées vers le bas quand la tête bouge.
- **Panneau de droite** : quatre onglets, Animation, Speech, Design (coupe, couleurs, style) et Export.
  Le bouton « Hide panel / Show panel » en haut à droite de la vue 3D le ferme et le rouvre (l'état et l'onglet sont mémorisés).
- **Exporter** : modèle `.glb` (en mètres, utilisable dans Blender, Unity, Godot,
  les visionneuses 3D…, avec le copyright dans ses métadonnées), capture `.png`, texture du visage.

L'avatar est gardé dans le navigateur (IndexedDB) et revient au prochain lancement.

## Conseils pour un bon scan

Lumière douce et de face, pas de contre-jour, pas de lunettes, expression neutre bouche fermée,
le visage à environ 50 cm de la caméra.

## Limites

- Le visage vient d'un maillage de 468 points : la forme est fidèle mais simplifiée. L'arrière
  de la tête, les cheveux et le corps sont générés, pas scannés.
- Le corps et les mains sont stylisés (formes simples, pas d'ongles ni de plis).
- Depuis un téléphone sur le réseau local, la caméra est bloquée par le navigateur (il faudrait du HTTPS).

## Un retour, une idée ?

Un problème, ou une évolution qui te ferait plaisir ? [Ouvre un ticket](https://github.com/SebastienPaviot/MyAIAvatar/issues/new/choose). Il faut un compte GitHub gratuit, et les tickets sont publics.

## Contenu

| Dossier / fichier | Rôle |
|---|---|
| `index.html`, `style.css` | Interface |
| `js/app.js` | Déroulé : scan, photos, visionneuse, exports, mode webcam |
| `js/facegeo.js` | Maillage du visage, alignement 3D (méthode de Horn), symétrie |
| `js/texture.js` | Dépliage et fusion des prises de vue en texture (GPU) |
| `js/avatar.js` | Tête, crâne, corps, animations, reprise des mouvements |
| `js/hands.js` | Mains articulées (paume, doigts, postures) |
| `js/hair.js` | Cheveux : mèches générées sur le crâne, coiffures, collisions, balancement |
| `js/vision.js` | Détection MediaPipe (visage, corps, mains, cheveux) et webcam |
| `js/speech.js` | Parole : synthèse vocale et micro convertis en mouvements de bouche |
| `js/store.js` | Sauvegarde locale (IndexedDB) |
| `models/` | Modèles MediaPipe (`face_landmarker`, `pose_landmarker_lite`, `hand_landmarker`, `hair_segmenter`) et maillage canonique du visage |
| `vendor/` | Three.js 0.187 (licence MIT) et MediaPipe Tasks Vision 1.3.0 (licence Apache 2.0) |
