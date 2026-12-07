package app.entropy.game;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;

import android.os.SystemClock;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Exercise the packaged WebView, including its offline assets and simulation clock. */
@RunWith(AndroidJUnit4.class)
public class LaunchTest {
    @Test
    public void startCampaignShift() throws Exception {
        assertEquals("app.entropy.game",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getPackageName());

        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            await(activity, "location.origin === 'https://localhost' && !!document.querySelector('.title-screen')");
            click(activity, "Array.from(document.querySelectorAll('nav button')).find(b => b.textContent.includes('Campaign'))");
            click(activity, "document.querySelector('.level-card .play')");
            await(activity, "!!document.querySelector('.hud-top')");
            evaluate(activity, "document.querySelector('.banner .btn.primary')?.click()");
            await(activity, "!!document.querySelector('.clock')?.textContent");
            String start = evaluate(activity, "document.querySelector('.clock').textContent");
            long end = SystemClock.elapsedRealtime() + 30000;
            while (SystemClock.elapsedRealtime() < end) {
                String time = evaluate(activity, "document.querySelector('.clock')?.textContent");
                if (time != null && !time.equals("null") && !time.equals(start)) return;
                SystemClock.sleep(250);
            }
            throw new AssertionError("The offline shift clock stayed at " + start);
        }
    }

    private static void click(ActivityScenario<MainActivity> activity, String expression) throws Exception {
        await(activity, "!!(" + expression + ")");
        evaluate(activity, "(" + expression + ").click()");
    }

    private static void await(ActivityScenario<MainActivity> activity, String expression) throws Exception {
        long end = SystemClock.elapsedRealtime() + 60000;
        while (SystemClock.elapsedRealtime() < end) {
            if ("true".equals(evaluate(activity, expression))) return;
            SystemClock.sleep(250);
        }
        throw new AssertionError("WebView timed out waiting for " + expression);
    }

    private static String evaluate(ActivityScenario<MainActivity> activity, String javascript) throws Exception {
        ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
        activity.onActivity(app -> app.getBridge().getWebView().evaluateJavascript(javascript, value ->
            result.offer(value == null ? "null" : value)));
        String value = result.poll(20, TimeUnit.SECONDS);
        assertNotNull("No JavaScript response from WebView", value);
        return value;
    }
}
