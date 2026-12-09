-- Token price feeds made from the wallet ledger's token mapping copied a native coin's wallet
-- provider id (Zerion calls ether "eth") into price_feeds.provider_id, where the quote providers
-- read it as a CoinGecko id. CoinGecko has no coin "eth", so those feeds never priced. Clear the
-- copied id on the feeds that mapping made, so they price by their chain's native coin again.
update public.price_feeds
set provider_id = null
where provider in ('defillama', 'coingecko')
  and contract_address is null
  and chain is not null
  and provider_id is not null
  and provider_id not like '%:%'
  and notes = 'Created from the wallet ledger''s token mapping.';
