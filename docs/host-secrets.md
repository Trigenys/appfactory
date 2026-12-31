# Secrets d'hôte distribués par AppFactory

Choix et alternatives : [ADR](adr-host-secret-delivery.md).

```text
workflow manuel (OIDC) -> AppFactory -> génère la valeur -> secrets Worker
                                     -> la chiffre pour chaque hôte autorisé (D1)
hôte (minuteur, sortant seulement) -> requête signée -> déchiffre -> systemd-creds -> service
```

## État à la fusion

Désactivé : les routes `/infrastructure/host-secrets/*` répondent `503 HOST_SECRETS_DISABLED`, le
catalogue est vide, la migration n'est pas appliquée et rien n'est installé sur un serveur.

## Activation

Chaque ligne est une action réelle, à décider.

1. Appliquer `migrations/host-secrets/0001_host_secrets.sql` à la base D1 liée à `COMMAND_CENTER_DB`.
2. Ajouter `HOST_SECRETS_ENABLED="true"` aux `vars` de `wrangler.jsonc` par une PR, qui adapte aussi
   le test qui vérifie son absence.
3. Vérifier les jetons déjà détenus par AppFactory : écriture et suppression de secrets Worker
   (`CLOUDFLARE_PAGES_D1_TOKEN`, sinon `CLOUDFLARE_API_TOKEN`, droit « Workers Scripts Edit ») et,
   pour une source R2, `CLOUDFLARE_R2_TOKEN`. Tous les Workers visés sont dans le compte
   `CLOUDFLARE_ACCOUNT_ID`.
4. Amorcer l'hôte (ci-dessous) et déclarer les secrets dans `src/host-secrets-catalog.ts`.

## Amorçage d'un hôte

C'est la seule action humaine. AppFactory n'a aucune racine de confiance indépendante pour une
machine (pas d'identité d'instance attestée) : quelqu'un doit affirmer « cette clé publique est
celle de mon serveur ». Aucune valeur secrète n'est vue ni copiée.

1. Vérifier que le compte des runners CI n'est membre ni de `sudo` ni de `docker` (`id <compte>`).
2. En root sur l'hôte, depuis une copie relue du dépôt :
   `sh infrastructure/host-secrets/install.sh <id-hote> <url-appfactory>`.
   La clé de signature Ed25519 et l'identité `age` sont créées directement chiffrées par la machine ;
   seules leurs moitiés publiques et une empreinte s'affichent.
3. Proposer ce JSON dans `hosts` du catalogue par une PR. La personne qui fusionne le compare à ce
   que l'hôte a affiché.
4. Après le déploiement : workflow « Host secrets (manual) », opération `reconcile`, puis
   `systemctl enable --now appfactory-host-secrets.timer` sur l'hôte.

## Déclarer un secret

```ts
{ id: "vps-health-notify-token", source: { kind: "random" },
  hosts: ["mon-hote"], service: "vps-health.service",
  workers: [{ worker: "<worker-notify>",
    bindings: ["NOTIFY_CALLER_VPS_HEALTH_TOKEN", "NOTIFY_CALLER_VPS_HEALTH_B_TOKEN"] }] }
```

- `hosts` + `service` : seuls ces hôtes peuvent l'obtenir ; le service est redémarré après
  installation.
- Deux `bindings` : un vérificateur qui accepte deux emplacements (rotation sans coupure). Un seul :
  un client.
- `minimumHosts` : refuse l'émission si trop peu d'hôtes peuvent conserver la valeur.

L'unité consommatrice lit le fichier, jamais une variable écrite sur disque :

```ini
[Service]
LoadCredentialEncrypted=vps-health-notify-token:/etc/credstore.encrypted/vps-health-notify-token
ExecStart=/usr/local/bin/mon-service
# Le service lit $CREDENTIALS_DIRECTORY/vps-health-notify-token
```

### Consommateurs prévus

Aucun n'est déclaré ni branché par cette livraison.

| Secret | Déclaration | À adapter avant |
| --- | --- | --- |
| Jeton Notify de la supervision | `random`, hôte + deux emplacements sur Notify | Notify : deux appelants dans `NOTIFY_API_CALLERS_JSON` et `NOTIFY_CONFIRMED_ALERT_CALLERS_JSON` ; le service lit le fichier |
| Mot de passe `restic` | `random`, deux hôtes, `minimumHosts: 2` | `BACKUP_PASSWORD_FILE=%d/restic-password` ; hook ci-dessous |
| Destination de sauvegarde sur R2 | `r2-temporary`, fichier `AWS_*` | le script lit le fichier ; un autre fournisseur demande une nouvelle `source` |
| Clé d'API WAHA | `random`, hôte vérificateur + Worker client | WAHA tourne sous Docker : une unité lit le fichier et le passe au conteneur |
| Jeton Notify du Worker de preuves | `random`, `hosts: []`, Worker client + deux emplacements Notify | mêmes variables Notify que la première ligne |

### Hook

`/etc/appfactory-host-secrets/hooks/<id>`, exécutable et installé par root, reçoit
`NEW_CREDENTIAL_FILE` et `OLD_CREDENTIAL_FILE` (vide la première fois) avant le remplacement. S'il
échoue, l'ancienne valeur reste en place et rien n'est acquitté. Pour `restic` : ajouter la nouvelle
clé au dépôt, vérifier qu'elle l'ouvre, puis retirer l'ancienne. Sa sortie est jetée.

## Exploitation

| Opération du workflow | Effet |
| --- | --- |
| `status` | versions, acquittements, révocations, trace |
| `reconcile` | émet ce qui manque, retire les versions remplacées ; sans effet si convergé |
| `rotate` | nouvelle version ; l'ancienne reste valable tant que tous les hôtes n'ont pas acquitté. Lève une révocation du secret |
| `revoke-secret` | supprime tout de suite les liaisons Worker ; l'hôte efface le secret au passage suivant |
| `revoke-host` | refuse tout de suite cette identité ; lancer ensuite `reconcile` pour changer les valeurs qu'elle connaissait |

Sur l'hôte : `appfactory-host-secrets sync` force un passage ;
`appfactory-host-secrets fetch <id> <version>` réinstalle une version antérieure à côté de la
courante (`<id>-v<version>`), pour ouvrir une ancienne sauvegarde.

La trace (`appfactory_host_secret_events`) garde l'acteur, l'action, le secret, la version, l'hôte et
l'heure ; jamais la valeur, seulement une empreinte tronquée.

## Limites

- Hôte vérificateur d'une clé unique (WAHA) et client Worker : après une rotation, les appels
  échouent jusqu'au passage de l'hôte (5 minutes et demie au plus).
- Secret partagé entre Workers seulement : l'ancien emplacement est supprimé par le premier
  `reconcile` lancé au moins 15 minutes après la rotation. Rien ne le lance tout seul.
- Révoquer n'atteint que ce qu'AppFactory ou l'agent possèdent : un identifiant R2 temporaire reste
  valable jusqu'à son expiration (7 jours au plus), et une clé déjà ajoutée à un dépôt `restic` doit
  en être retirée.
- La supervision du minuteur n'est pas fournie : un hôte qui ne tire plus garde ses dernières valeurs.
- Changer de nom d'appelant Notify à chaque rotation peut produire un reçu confirmé en double.
- Un hôte révoqué n'est plus servi mais garde ses copies sur disque : ce sont les nouvelles valeurs
  émises ensuite qui les rendent inutiles. Pour le réenrôler, supprimer ses deux identités dans
  `/etc/credstore.encrypted` puis relancer `install.sh`.
- Root sur l'hôte lit tout. Les comptes sans privilège ne lisent ni les fichiers, ni les clés, ni ne
  peuvent signer une demande.

## Vérifications

- `npm run test:host-secrets` : courtier réel, SQLite à la place de D1, fournisseurs simulés.
- Job CI `host-secrets-agent` : agent, unités, `systemd`, `age` et courtier réels sur un runner
  Ubuntu 24.04 jetable.
- Non couverts : Cloudflare réel, serveur réel, `restic`, Notify et WAHA réels.
