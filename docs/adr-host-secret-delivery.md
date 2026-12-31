# ADR : distribuer des secrets à un serveur depuis AppFactory

Statut : proposé. Rien n'est activé par la fusion.

## Besoin

Un serveur et des Workers doivent partager des secrets que personne ne crée ni ne voit, avec
rotation, révocation, contrôle d'accès et trace. Le serveur n'ouvre aucun port : il tire.

## Ce qui existe déjà

| Brique | Réutilisée | Ce qu'elle ne fait pas |
| --- | --- | --- |
| Appels OIDC autorisés (`src/auth.ts`) | oui, même modèle | identifier une machine |
| Listes relues côté serveur ([lab secrets](lab-secrets.md), [interservice](interservice-secret-atelier-notify.md), paire Access) | oui, le catalogue | livrer hors de Cloudflare |
| Écriture de secrets Worker, identifiants R2 temporaires | oui | rotation avec chevauchement, révocation |
| Identité de l'émetteur de journaux du serveur | non : jeton au porteur dans un fichier d'environnement root (le mTLS reste un banc d'essai) | prouver quel hôte demande |

Il manquait : une identité par hôte, la livraison, les versions, la révocation et la trace.

## Options

| Option | Verdict |
| --- | --- |
| Vault ou OpenBao avec son agent | écartée : un serveur à exploiter, déverrouiller et sauvegarder, et l'agent doit quand même être amorcé |
| Infisical, hébergé ou auto-hébergé | écartée : nouveau compte ou nouveau service avec sa base |
| `sops` + `age`, chiffrés dans Git | écartée : quelqu'un doit produire la valeur, et rien ne contrôle ni ne révoque à l'exécution |
| `systemd-creds` seul | protège au repos, ne distribue rien |

## Décision

**Adopt** `age` et `systemd-creds`/`LoadCredentialEncrypted`, **Build** un courtier réduit dans
AppFactory et un agent hôte d'un seul fichier : c'est le seul choix sans nouveau service, compte ni
port, et il réutilise l'autorisation et l'écriture de secrets déjà relues.

## Conséquences

- AppFactory voit la valeur au moment où il la produit et ne la conserve que chiffrée pour les hôtes
  autorisés (empreinte tronquée en clair). Son compte Cloudflare reste la racine de confiance.
- Au repos sur l'hôte, la clé machine est lisible par root : un disque complet copié la contient.
- L'amorçage de chaque hôte demande une action root et une PR relue
  ([mode d'emploi](host-secrets.md#amorçage-dun-hôte)).
