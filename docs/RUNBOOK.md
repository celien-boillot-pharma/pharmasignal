# Runbook — exploitation

> Document vivant. Les sections déploiement, sauvegardes et restauration seront complétées avec la mise en production.

## Calendly : webhook temps réel (production)

Sans webhook, les RDV sont relus **toutes les 5 minutes**. Le webhook ramène ce délai à quelques secondes. Il exige une URL publique HTTPS, donc la production.

1. Choisir une clé de signature longue et aléatoire, par exemple avec `openssl rand -hex 32`. La coller dans **Connecteurs → Calendly → Clé de signature du webhook**.
2. Récupérer l'URI de l'organisation : `GET https://api.calendly.com/users/me`, champ `current_organization`.
3. Créer l'abonnement **une seule fois**, avec un jeton qui a le scope `webhooks:write`. Pour la portée `organization`, ce jeton doit appartenir à un admin de l'organisation Calendly :

```bash
curl -X POST https://api.calendly.com/webhook_subscriptions \
  -H "Authorization: Bearer $CALENDLY_TOKEN" -H "Content-Type: application/json" \
  -d '{"url":"https://<domaine>/api/webhooks/calendly","events":["invitee.created","invitee.canceled","invitee_no_show.created"],"organization":"<URI organisation>","scope":"organization","signing_key":"<clé de l’étape 1>"}'
```

4. Vérifier : prendre un RDV de test. Il doit apparaître dans **Rendez-vous** en moins d'une minute.

Fonctionnement : l'API vérifie la signature (HMAC-SHA256 sur le corps brut, tolérance de 3 minutes), puis se contente de lancer la synchronisation Calendly en lecture. Une signature invalide renvoie 401 ; si aucune clé n'est configurée, la réponse est 503.

## Séquence de relance du simulateur (Brevo)

- La durée bloquée se règle dans **Connecteurs → Brevo → Durée de la séquence de relance** (8 j par défaut). Si l'automation Brevo change (nombre d'emails, délais), il faut l'ajuster.
- Recommandé : ajouter dans Brevo une condition de sortie « RDV pris » à l'automation, pour ne plus relancer quelqu'un qui a déjà réservé.
