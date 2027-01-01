package BarServer::Launcher;
# Settings for BAR's own launcher (https://github.com/beyond-all-reason/spring-launcher) that make it
# connect to this server and look for maps here first.

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

use HTTP::Tiny;
use JSON::PP;
use BarServer::Settings qw(LOBBY_PORT DOWNLOAD_PORT);

use constant {
    OFFICIAL_URL => 'https://launcher-config.beyondallreason.dev/config.json',
    REFRESH_S => 600,
};
my %SETUPS = ('manual-win' => 1, 'manual-linux' => 1);

sub new($class, %options) { return bless { copy => $options{copy}, fetched => 0 }, $class }

# The official settings, so that players and server always use the same engine. The last good copy
# bridges the time when BAR's site cannot be reached.
sub official($self) {
    return $self->{official} if $self->{official} && time - $self->{fetched} < REFRESH_S;
    my $response = HTTP::Tiny->new(timeout => 10)->get(OFFICIAL_URL);
    my $text = $response->{success} ? $response->{content} : read_file($self->{copy});
    my $official = eval { decode_json($text) } // $self->{official}
        // die "BAR's launcher settings cannot be loaded ($response->{status} $response->{reason})\n";
    write_file($self->{copy}, $text) if $response->{success};
    $self->@{qw(official fetched)} = ($official, time);
    return $official;
}

sub read_file($file) {
    open my $handle, '<:raw', $file or return '';
    local $/ = undef;
    return <$handle>;
}

sub write_file($file, $text) {
    open my $handle, '>:raw', $file or die "cannot write $file: $!\n";
    print {$handle} $text;
    return;
}

# The settings for players who reach this server under the given address.
sub settings_for($self, $address) {
    my $official = $self->official;
    my $base = "http://$address:" . DOWNLOAD_PORT;
    my @setups = map { adapt_setup($_, $base) } grep { $SETUPS{ $_->{package}{id} // '' } } $official->{setups}->@*;
    return {
        title => $official->{title}, setups => \@setups, links => [],
        default_springsettings => $official->{default_springsettings} // {},
        json_files => { 'chobby_config.json' => {
            server => { address => $address, port => LOBBY_PORT, protocol => 'spring', serverName => 'Friends' },
            game => 'byar',
        } },
    };
}

sub adapt_setup($setup, $base) {
    my %adapted = (
        $setup->%*, config_url => "$base/launcher.json", auto_download => JSON::PP::true, auto_start => JSON::PP::true,
        package => { $setup->{package}->%*, display => 'Friends' },
        env_variables => { ($setup->{env_variables} // {})->%*, PRD_HTTP_SEARCH_URL => "$base/find" },
    );
    # Problems here are not for BAR's support team.
    delete @adapted{qw(logs_s3_bucket log_upload_url)};
    return \%adapted;
}

sub search_url($self) {
    my ($setup) = grep { $SETUPS{ $_->{package}{id} // '' } } $self->official->{setups}->@*;
    return $setup->{env_variables}{PRD_HTTP_SEARCH_URL};
}

1;
