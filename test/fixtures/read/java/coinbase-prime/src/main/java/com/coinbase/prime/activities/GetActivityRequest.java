// Copied from coinbase/prime-sdk-java@6346f411ef80ea08f604df161ab07e501cfe12f5, src/main/java/com/coinbase/prime/activities/GetActivityRequest.java
// lines 17-44 and the closing brace (license header, setter and builder cut). Apache License 2.0, Copyright 2024-present Coinbase Global, Inc.
package com.coinbase.prime.activities;

import static com.coinbase.core.utils.Utils.isNullOrEmpty;

import com.coinbase.core.errors.CoinbaseClientException;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;

/** Get Activity by Activity ID */
public class GetActivityRequest {
  /** Id of the activity to retrieve */
  @JsonProperty(required = true, value = "activity_id")
  @JsonIgnore
  private String activityId;

  public GetActivityRequest() {}

  public GetActivityRequest(String activityId) {
    this.activityId = activityId;
  }

  public GetActivityRequest(Builder builder) {
    this.activityId = builder.activityId;
  }

  public String getActivityId() {
    return activityId;
  }
}
