package dev.taskdesk.mobile.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import dev.taskdesk.mobile.PairCode
import dev.taskdesk.mobile.tr
import kotlinx.coroutines.launch

private enum class Cam { Asking, Granted, Denied, None }

/**
 * Add server (Settings › Environments, the list's switcher; the first pairing is the setup wizard's J1, setup/ServerWizard.kt): any Taskdesk code works here, a server's setup
 * code or a computer's join code (the phone joins and asks for its own token, Store.join), a phone code from Settings ›
 * Environments › Taskdesk network; an old taskdesk://pair link says how to get a phone code (`Pairing.OLD_CODE`, shown as
 * `joinError`). This screen asks for the camera and scans right away; "Type the code instead" is the fallback below (the server's address and the short code shown under the QR code,
 * [TypeCode], or the pasted link), opened by itself when the camera is denied or missing. The phone's own camera app still opens such a link here too. `adding`: "Add server" (Settings › Environments,
 * the list's switcher): a pairing adds the server and switches to it.
 */
@Composable
fun PairScreen(onPair: (String) -> Boolean, onBack: (() -> Unit)? = null, joining: Boolean = false, joinError: String? = null, adding: Boolean = false) {
    val p = LocalPalette.current
    val clip = LocalClipboardManager.current
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val owner = LocalLifecycleOwner.current
    var cam by remember {
        mutableStateOf(if (!hasCamera(context)) Cam.None else if (cameraAllowed(context)) Cam.Granted else Cam.Asking)
    }
    var manual by remember { mutableStateOf(false) }
    var notPairing by remember { mutableStateOf(false) }
    var link by remember { mutableStateOf("") }
    var badLink by remember { mutableStateOf(false) }

    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        cam = if (ok) Cam.Granted else Cam.Denied
        if (!ok) manual = true
    }
    LaunchedEffect(Unit) {
        when (cam) {
            Cam.Asking -> ask.launch(Manifest.permission.CAMERA)
            Cam.None -> manual = true
            else -> {}
        }
    }
    // Back from the system settings with the camera allowed: scan at once.
    DisposableEffect(owner) {
        val obs = LifecycleEventObserver { _, e ->
            if (e == Lifecycle.Event.ON_RESUME && cam == Cam.Denied && cameraAllowed(context)) cam = Cam.Granted
        }
        owner.lifecycle.addObserver(obs)
        onDispose { owner.lifecycle.removeObserver(obs) }
    }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (onBack != null) {
            androidx.activity.compose.BackHandler { onBack() }
            TextButton(onClick = onBack, contentPadding = PaddingValues(0.dp)) { Text(tr("Back")) }
        }
        Text(if (adding) tr("Add server") else tr("Connect to Taskdesk"), style = MaterialTheme.typography.headlineSmall, color = p.ink)
        Text(
            tr("Scan any Taskdesk code: your server's setup code, a computer code or a phone code from Settings › Environments › Taskdesk network."),
            color = p.inkMuted,
        )
        if (joinError != null) Text(joinError, color = MaterialTheme.colorScheme.error)
        val frame = Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(16.dp))
        // Once a code is read and the phone joins, the camera gives way to a loading view of the same size.
        if (joining) Box(frame.background(p.inkMuted.copy(alpha = 0.08f)), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
                ShimmerText(tr("Connecting to your server…"), style = MaterialTheme.typography.titleMedium)
                Text(tr("This can take up to a minute."), color = p.inkMuted, style = MaterialTheme.typography.bodySmall)
            }
        } else when (cam) {
            Cam.Granted -> Box(frame) {
                QrScanner(
                    onCode = { code ->
                        if (joining) return@QrScanner
                        if (onPair(code)) {
                            notPairing = false
                            dev.taskdesk.mobile.Haptics.longPress(haptic)
                        } else {
                            notPairing = true
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                )
                if (notPairing) {
                    Text(
                        tr("Not a Taskdesk connection code"),
                        color = Color.White,
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp)
                            .background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(50)).padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }
            Cam.Asking -> Box(frame.background(Color.Black))
            Cam.Denied -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(tr("Taskdesk may not use the camera, so it cannot scan the code. Allow it, or type the code below."), color = p.inkMuted)
                OutlinedButton(onClick = {
                    // Asks again while Android still lets it, else the app's page in the system settings.
                    val act = context as? android.app.Activity
                    if (act?.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA) == true) {
                        ask.launch(Manifest.permission.CAMERA)
                    } else {
                        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                    }
                }) { Text(tr("Allow the camera")) }
            }
            Cam.None -> Text(tr("This phone has no camera to scan with. Type the code below."), color = p.inkMuted)
        }

        TextButton(onClick = { manual = !manual }, contentPadding = PaddingValues(0.dp)) {
            Text(if (manual) tr("Hide") else tr("Type the code instead"))
        }
        if (manual) {
            TypeCode(enabled = !joining, onPair = onPair)
            OutlinedTextField(
                value = link,
                onValueChange = { link = it; badLink = false },
                label = { Text(tr("Or paste the connection link or invite link")) },
                isError = badLink,
                supportingText = {
                    if (badLink) Text(tr("Not a Taskdesk code."))
                },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
            OutlinedButton(onClick = {
                val text = link.ifBlank { clip.getText()?.text.orEmpty() }
                badLink = !onPair(text)
                if (!badLink) link = ""
            }) { Text(if (link.isBlank()) tr("Paste and connect") else tr("Connect with the link")) }
        }
        TextButton(onClick = { openPrivacy(context) }) { Text(tr("Privacy policy")) }
    }
}


/**
 * "Type the code instead" (PairScreen, the setup's J1 invite screen): the server's address and the short code that Add
 * phone shows under its QR code (web TypeCodeRow). [PairCode.fetch] checks both, asks the server for the invite link
 * behind the code and the link goes to `onPair` like a scanned one. A whole link typed or pasted into a field is used as
 * it is.
 */
@Composable
internal fun TypeCode(enabled: Boolean, onPair: (String) -> Boolean) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var address by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    fun go() {
        if (busy || address.isBlank() && code.isBlank()) return
        val link = listOf(code, address).firstOrNull { it.contains("taskdesk://") }
        if (link != null) {
            problem = if (onPair(link.trim())) null else tr("Not a Taskdesk code.")
            return
        }
        busy = true
        problem = null
        scope.launch {
            when (val r = PairCode.fetch(address, code)) {
                is PairCode.Result.Link -> if (onPair(r.link)) { address = ""; code = "" } else problem = tr("Not a Taskdesk code.")
                is PairCode.Result.Problem -> problem = r.text
            }
            busy = false
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr("Type the server and the code shown under the QR code on the computer."), color = p.inkMuted, style = MaterialTheme.typography.bodySmall)
        OutlinedTextField(
            value = address, onValueChange = { address = it; problem = null },
            label = { Text(tr("Server")) }, placeholder = { Text("192.0.2.10") }, // i18n-ignore: an address's form
            singleLine = true, enabled = enabled && !busy, modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false, imeAction = ImeAction.Next),
        )
        OutlinedTextField(
            value = code, onValueChange = { code = it; problem = null },
            label = { Text(tr("Code")) }, placeholder = { Text("ABCD-EFGH-JKMN") }, // i18n-ignore: a code's form
            singleLine = true, enabled = enabled && !busy, modifier = Modifier.fillMaxWidth(),
            isError = problem != null, supportingText = { problem?.let { Text(it) } },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { go() }),
        )
        Button(onClick = { go() }, enabled = enabled && !busy && address.isNotBlank() && code.isNotBlank()) {
            Text(tr("Connect"), modifier = Modifier.busy(busy))
        }
    }
}
