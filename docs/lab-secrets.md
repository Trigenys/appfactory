# AppFactory : secrets des bancs d'essai, sans copie manuelle

## But

Poser dans les Workers jetables d'un banc d'essai les secrets dérivés d'un fournisseur, sans qu'une
personne, un poste ou GitHub ne les voie. Même principe que [Neon](neon-managed-provisioning.md).

`POST /infrastructure/lab-secrets`, corps `{"profile":"sec04a","operation":"..."}`. Un profil est une
constante relue dans `src/lab-secrets.ts` ; l'appelant ne choisit ni Worker, ni bucket, ni nom de secret.
Tout Worker d'un profil porte le préfixe du banc (`sec04a-lab-`).

| Opération | Effet | Accès détenu par AppFactory |
|---|---|---|
| `healthchecks` | Crée ou corrige les contrôles du profil, pose leurs adresses de signal | `HEALTHCHECKS_API_KEY` |
| `healthchecks-remove` | Supprime ces seuls contrôles (nettoyage) | `HEALTHCHECKS_API_KEY` |
| `r2-read` | Pose un accès R2 temporaire : lecture seule, un bucket, un préfixe, une heure | `CLOUDFLARE_R2_TOKEN` (existant) |

## Appelant

Uniquement `.github/workflows/lab-secrets.yml` de `Trigenys/appfactory`, lancé à la main sur `main`,
avec l'audience OIDC `appfactory-lab-secrets`. Réponse : noms et codes fixes, jamais une valeur.

## Préalable unique

`HEALTHCHECKS_API_KEY` : clé en lecture-écriture d'un projet Healthchecks **réservé aux bancs**. Healthchecks
n'a pas de clé de compte et n'offre pas d'API pour en créer ; sans elle, `healthchecks` répond
`HEALTHCHECKS_API_KEY_NOT_CONFIGURED` et les autres opérations fonctionnent. Les alertes partent vers toutes
les intégrations de ce projet.

`r2-read` ne demande aucun nouveau secret : l'accès temporaire est dérivé du jeton R2 existant et n'en dépasse
pas les droits. Il n'y a pas de repli vers un jeton Cloudflare plus large.

## Comportement

- `healthchecks` convergé : aucune écriture. Un secret ne se relit pas ; l'étiquette `secret-stored`, posée sur
  le contrôle après l'écriture, prouve qu'elle a abouti. Une exécution interrompue est réparée par la suivante.
- `r2-read` : **exception assumée à l'idempotence**, chaque appel délivre un nouvel accès d'une heure. Les
  éléments sont dans un seul secret JSON (`R2_READER_CREDENTIALS`), donc jamais mélangés entre deux appels.
  Un accès délivré ne se révoque pas seul ; il expire.
- Le Worker cible doit exister et ne pas déclarer le même nom comme variable ordinaire.

## Telegram : volontairement absent

Un jeton de bot ne se dérive pas par API et Notify le détient déjà. Le copier dans AppFactory créerait un second
détenteur. L'essai de réception réelle passe par Notify.

## Choix

Adopt : aides `listSecretNames` / `putSecret`, vérification OIDC, API d'accès temporaires R2. Écarté : créer un
jeton R2 par API, qui exigerait un droit de création de jetons sur tout le compte.

Références : [API Healthchecks](https://healthchecks.io/docs/api/),
[accès temporaires R2](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/).
