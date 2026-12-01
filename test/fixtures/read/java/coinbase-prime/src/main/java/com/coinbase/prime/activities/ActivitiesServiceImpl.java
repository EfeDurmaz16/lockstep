// Copied from coinbase/prime-sdk-java@6346f411ef80ea08f604df161ab07e501cfe12f5, src/main/java/com/coinbase/prime/activities/ActivitiesServiceImpl.java
// lines 17-30 and 53-75 (license header and two methods cut). Apache License 2.0, Copyright 2024-present Coinbase Global, Inc.
package com.coinbase.prime.activities;

import com.coinbase.core.common.HttpMethod;
import com.coinbase.core.service.CoinbaseServiceImpl;
import com.coinbase.prime.client.CoinbasePrimeClient;
import com.coinbase.prime.errors.CoinbasePrimeException;
import com.fasterxml.jackson.core.type.TypeReference;
import java.util.List;

public class ActivitiesServiceImpl extends CoinbaseServiceImpl implements ActivitiesService {
  public ActivitiesServiceImpl(CoinbasePrimeClient client) {
    super(client);
  }

  @Override
  public GetActivityResponse getActivity(GetActivityRequest request) throws CoinbasePrimeException {
    return this.request(
        HttpMethod.GET,
        String.format("/activities/%s", request.getActivityId()),
        request,
        List.of(200),
        new TypeReference<GetActivityResponse>() {});
  }

  @Override
  public GetPortfolioActivityResponse getPortfolioActivity(GetPortfolioActivityRequest request)
      throws CoinbasePrimeException {
    return this.request(
        HttpMethod.GET,
        String.format(
            "/portfolios/%s/activities/%s", request.getPortfolioId(), request.getActivityId()),
        request,
        List.of(200),
        new TypeReference<GetPortfolioActivityResponse>() {});
  }
}
