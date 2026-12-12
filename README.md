# Kaufland ↔ Shopify Sync

Importeert verkooporders van Kaufland Global Marketplace in Shopify, werkt de voorraad per storefront bij en meldt tracking vanuit Shopify terug. De koppeling gebruikt Kaufland Seller API v2 en Shopify Admin GraphQL.

## Kaufland instellen

- Vul de client key en het secret van je verkoopaccount in. Geef in `MARKETS` de actieve storefronts op, bijvoorbeeld `de,at,nl`. De API-sleutel moet toegang hebben tot aanbiedingen en bestellingen.
- Alleen door de verkoper verzonden [orderregels](https://sellerapi.kaufland.com/?page=orders) met status `need_to_be_sent` komen voor import in aanmerking. De prijs bevat al de korting. Verzendkosten worden apart opgeteld. De klant betaalt in de oorspronkelijke valuta.
- De match verloopt via product-EAN en Shopify-barcode. Een afwijkend offer-ID overschrijft die koppeling niet. Alleen het veld `amount` van een bestaande aanbieding met status `AVAILABLE` verandert. Prijzen en andere instellingen blijven gelijk.
- De tags zijn `Kaufland`, `Kaufland-sync` en `Kaufland-verzonden`. Elke verzonden orderregel wordt afzonderlijk bevestigd, inclusief vervoerder en trackingnummer.

## Gebruik

Vereist Node.js 22.12 of nieuwer. Geen npm-afhankelijkheden. Gebruik één installatie per verkoopaccount en Shopify-winkel. Kies een eigen, blijvende statusmap per installatie.

```sh
umask 077
cp .env.example .env
# Vul de lokale configuratie aan. Laat LIVE eerst op false staan.
npm test
npm run dry-run
```

Gebruik voor Shopify de subdomeinnaam zonder protocol, een client-ID en een client secret voor de client-credentials-flow. De app heeft toegang nodig tot producten, voorraad, klanten, conceptbestellingen en bestellingen, inclusief schrijven voor de laatste drie. Configureer indien nodig het tekstmetaveld `custom.marketplace_bestelnummer`. Gebruik de juiste valuta voor elke markt. De applicatie rekent bedragen nooit zelf om.

Controleer de tellingen en `.state/review.json`. Zet vervolgens `LIVE=true` om wijzigingen toe te staan en voer `npm run sync` uit. Voor een afzonderlijke taak gebruik je `npm run sync:orders`, `npm run sync:tracking` of `npm run sync:stock`. De optie `--dry-run` wint altijd van de live-instelling. De proefrun leest beide API's en berekent zo nodig een concept zonder het op te slaan. Hij schrijft alleen lokale controlebestanden.

Voor automatische uitvoering kun je het volgende commando elke vijf minuten plannen met launchd of cron. Gebruik absolute paden en een privémap buiten de repository voor de configuratie, `STATE_DIR` en de logbestanden. Laat slechts één planner draaien. Een LaunchAgent werkt tijdens de gebruikerssessie.

```sh
/absolute/path/to/node --env-file=/private/path/sync.env /absolute/path/to/index.js all
```

## Wat gebeurt er per ronde?

1. Nieuwe orders worden gecontroleerd op eerder gebruik van het bestelnummer, adres, product, valuta en totaal. Alleen een unieke, actieve Shopify-variant wordt gekoppeld. De klant wordt op naam en adres gezocht en zo nodig aangemaakt. Elke regel krijgt de werkelijke verkoopprijs. Alleen na een sluitende berekening wordt het concept afgerond en de order als betaald geregistreerd. De sync incasseert geen geld bij de klant.
2. Alleen door deze installatie gekoppelde en betaalde Shopify-orders worden op verzending gecontroleerd. De orderregel-ID blijft bewaard als regeleigenschap. Deelzendingen volgen de aantallen per regel. Per pakket is één trackingnummer met vervoerder nodig. Na bevestiging door de marktplaats krijgt de order een verzonden-tag. Deze koppeling maakt zelf geen verzendlabels.
3. Bij een gewijzigde Shopify-voorraad en dagelijks vanaf 06.00 lokale tijd worden de aanbiedingen gecontroleerd. Alleen bestaande, door de verkoper verzonden artikelen met voorraadbeheer worden bijgewerkt. Uitgangspunt is de totale variantvoorraad over alle Shopify-locaties, verminderd met `STOCK_BUFFER`, begrensd tussen nul en `STOCK_MAX`. Na een wijziging volgt een nieuwe vergelijking. De taak `stock` forceert een vergelijking.

## Controle en herstel

- Bij meer dan 20 stuks verschil op één aanbieding of meer wijzigingen dan het maximum van acht en een derde van de catalogus stopt de voorraadtaak. Controleer in `review.json` per regel de markt, aanbieding, Shopify-variant, oude voorraad en doelvoorraad. Alleen na controle kun je de exacte `hash` eenmalig als `REVIEW_HASH` instellen. Verwijder die instelling direct na de run.
- Het proces geeft een foutcode bij een mislukte taak. Controleer dan het log en `state.json` in de statusmap. Een onderbroken bestelling of niet-bevestigde verzending wordt niet blind opnieuw verstuurd. Vergelijk bij twijfel eerst het concept, de betaling en de zending op beide platforms. Maak een back-up voordat je een vastgelopen registratie herstelt. Verwijder nooit de hele statusmap als herstelstap.
- Annuleringen, retouren, terugbetalingen en onduidelijke matches vragen handmatige controle. Historische orders worden niet opnieuw opgebouwd. Shopify-controles op bestaande orderreferenties en verzendingen kijken 60 dagen terug. Controleer of er geen tweede orderimport of voorraadschrijver actief is.
- Deel geen configuratie, logboeken of statusbestanden. De status bevat interne referenties en voorraadgegevens. API-antwoorden en bezorgadressen worden niet gelogd.

## Licentie

[MIT](LICENSE)
