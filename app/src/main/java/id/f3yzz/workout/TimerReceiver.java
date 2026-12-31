package id.f3yzz.workout;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Notifikasi "istirahat selesai" saat aplikasi tidak terlihat atau layar terkunci. */
public class TimerReceiver extends BroadcastReceiver {
    static final int ID = 1;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (MainActivity.visible) return; // aplikasi terbuka: bunyi sudah diurus oleh halaman
        boolean sound = intent.getBooleanExtra("sound", true);
        boolean vibrate = intent.getBooleanExtra("vibrate", true);

        // Pengaturan channel tidak bisa diubah setelah dibuat, jadi satu channel per kombinasi.
        String channelId = "rest-" + (sound ? 1 : 0) + (vibrate ? 1 : 0);
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(channelId,
                "Rest timer" + (sound ? "" : " (senyap)") + (vibrate ? "" : " (tanpa getar)"),
                NotificationManager.IMPORTANCE_HIGH);
        if (!sound) channel.setSound(null, null);
        channel.enableVibration(vibrate);
        if (vibrate) channel.setVibrationPattern(new long[]{0, 300, 120, 300, 120, 500});
        manager.createNotificationChannel(channel);

        PendingIntent open = PendingIntent.getActivity(context, 0,
                new Intent(context, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        manager.notify(ID, new Notification.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("Istirahat selesai 💪")
                .setContentText("Lanjut set berikutnya.")
                .setContentIntent(open)
                .setAutoCancel(true)
                .build());
    }
}
