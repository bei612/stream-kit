package com.limelight.streamkit;

import static org.junit.Assert.*;
import org.junit.Test;

public class RecoveryPolicyTest {
  @Test public void repeatedFailuresKeepRetryingAtBoundedRate() {
    RecoveryPolicy policy = new RecoveryPolicy();
    for (long limit : new long[] {1000, 2000, 4000, 8000, 15000, 30000, 60000}) {
      long delay = policy.nextDelay();
      assertTrue(delay >= limit * 9 / 10 && delay <= limit);
    }
    for (int i = 0; i < 10000; i++) {
      long delay = policy.nextDelay();
      assertTrue(delay >= 54000 && delay <= 60000);
    }
    policy.reset();
    assertTrue(policy.nextDelay() <= 1000);
  }

  @Test public void onlyExpiredConnectionAuthCanRequestServerSideRevalidation() {
    assertTrue(RecoveryPolicy.rejoinRequired(new ManagedApi.Failure(401, "CONNECTION_UNAUTHORIZED")));
    assertFalse(RecoveryPolicy.rejoinRequired(new ManagedApi.Failure(410, "CONNECTION_TERMINATED")));
    assertFalse(RecoveryPolicy.rejoinRequired(new ManagedApi.Failure(401, "LINK_REVOKED")));
    assertTrue(RecoveryPolicy.transientFailure(new ManagedApi.Failure(409, "SESSION_CONFLICT")));
    for (int status : new int[] {400, 401, 403, 404, 410})
      assertFalse(RecoveryPolicy.transientFailure(new ManagedApi.Failure(status, "REJECTED")));
    for (int status : new int[] {0, 408, 429, 500, 502, 503, 504})
      assertTrue(RecoveryPolicy.transientFailure(new ManagedApi.Failure(status, "TEMPORARY")));
    assertFalse(RecoveryPolicy.transientFailure(new ManagedApi.Failure(502, "INVALID_PROTOCOL_RESPONSE")));
  }
}
