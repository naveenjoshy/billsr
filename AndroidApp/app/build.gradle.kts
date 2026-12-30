plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val apiUrl = providers.gradleProperty("billsr.apiUrl").get()
val webUrl = providers.gradleProperty("billsr.webUrl").get()

android {
    namespace = "com.billsr.agent"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.billsr.agent"
        minSdk = 28
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "API_URL", "\"${apiUrl.trimEnd('/')}\"")
        buildConfigField("String", "WEB_URL", "\"${webUrl.trimEnd('/')}\"")
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("io.socket:socket.io-client:2.1.2") {
        exclude(group = "org.json", module = "json")
    }
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
